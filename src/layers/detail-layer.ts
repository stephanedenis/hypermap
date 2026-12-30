// Détail vectoriel à la demande (z12/z13/z14) : rues locales, ruisseaux et libellés chargés via /api/detail
// pour la zone autour de la cible. Les géométries sont converties en rubans GPU drapés sur le terrain
// (même principe que VectorLayer) et les libellés sont exposés à BuiltinOverlay (qui donne priorité aux villes).
import { createProgram, getUniforms, hexToRgba, type UniformMap } from '../engine/gl';
import { TERRAIN_OCCLUSION_FRAGMENT } from './terrain-occlusion';
import type { CameraPose } from '../core/camera';
import type { AppState } from '../types';
import type { RenderEnv } from './vector-layer';
import { rectContains } from './overlay-layer';
import earcut from 'earcut';

export interface DetailDomain { west: number; south: number; east: number; north: number; kLon: number; kLat: number; widthKm: number; heightKm: number }
export interface DetailLabel { name: string; lon: number; lat: number; cls: string; kind: 'road' | 'water' }
export interface DetailRequest { zoom: number | null; fetchBBox: [number, number, number, number] | null; requiredBBox: [number, number, number, number] | null }
export interface DetailStatus { active: boolean; loading: boolean; error: string | null; zoom: number | null; roadLines: number; railLines: number; pathLines: number; bridgeLines: number; waterwayLines: number; waterPolygons: number; buildings: number; maxBuildingEdgeKm: number; labels: number; rect: [number, number, number, number] | null }

const ROAD_STYLES: Record<string, { order: number; widthKm: number; casingKm: number; fill: string; casing: string }> = {
  motorway: { order: 0, widthKm: 0.08, casingKm: 0.02, fill: '#ff9d3c', casing: '#2a1a0c' },
  trunk: { order: 1, widthKm: 0.07, casingKm: 0.018, fill: '#ffb75e', casing: '#2c1f10' },
  primary: { order: 2, widthKm: 0.058, casingKm: 0.016, fill: '#ffd078', casing: '#332715' },
  secondary: { order: 3, widthKm: 0.046, casingKm: 0.014, fill: '#ffe0a3', casing: '#3a301e' },
  tertiary: { order: 4, widthKm: 0.038, casingKm: 0.012, fill: '#f9e9c4', casing: '#3d3526' },
  minor: { order: 5, widthKm: 0.028, casingKm: 0.01, fill: '#f3eee2', casing: '#3f3a31' },
};
const ROAD_STYLE_ORDER = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor'];
const WATER_STYLES: Record<string, { order: number; widthKm: number; color: string; alpha: number }> = {
  river: { order: 0, widthKm: 0.045, color: '#3f8fd0', alpha: 0.92 },
  canal: { order: 1, widthKm: 0.036, color: '#3f8fd0', alpha: 0.9 },
  stream: { order: 2, widthKm: 0.022, color: '#5ea4dc', alpha: 0.88 },
};
const WATER_STYLE_ORDER = ['river', 'canal', 'stream'];
const DETAIL_CLASS_ALIASES: Record<string, string> = { residential: 'minor', unclassified: 'minor', living_street: 'minor' };
const RAIL_STYLES: Record<string, { order: number; widthKm: number; casingKm: number; fill: string; casing: string }> = {
  rail: { order: 0, widthKm: 0.024, casingKm: 0.012, fill: '#d8cfbf', casing: '#33281d' },
  highspeed: { order: 0, widthKm: 0.028, casingKm: 0.012, fill: '#e4dccb', casing: '#33281d' },
  light_rail: { order: 1, widthKm: 0.018, casingKm: 0.009, fill: '#c7d2dc', casing: '#2d3540' },
  tram: { order: 1, widthKm: 0.016, casingKm: 0.008, fill: '#c7d2dc', casing: '#2d3540' },
  subway: { order: 2, widthKm: 0.016, casingKm: 0.008, fill: '#aeb9c6', casing: '#252d38' },
  narrow_gauge: { order: 1, widthKm: 0.018, casingKm: 0.009, fill: '#cdbfa4', casing: '#33281d' },
  funicular: { order: 2, widthKm: 0.016, casingKm: 0.008, fill: '#c7d2dc', casing: '#2d3540' },
  monorail: { order: 2, widthKm: 0.018, casingKm: 0.009, fill: '#d0d8e0', casing: '#2d3540' },
};
const RAIL_STYLE_ORDER = ['rail', 'highspeed', 'light_rail', 'narrow_gauge', 'tram', 'subway', 'funicular', 'monorail'];
const PATH_STYLES: Record<string, { order: number; widthKm: number; color: string; alpha: number }> = {
  footway: { order: 0, widthKm: 0.011, color: '#e0cda8', alpha: 0.62 },
  cycleway: { order: 1, widthKm: 0.013, color: '#b7d8a8', alpha: 0.7 },
  path: { order: 2, widthKm: 0.01, color: '#d8c49e', alpha: 0.55 },
  steps: { order: 3, widthKm: 0.01, color: '#d8c49e', alpha: 0.55 },
  pedestrian: { order: 4, widthKm: 0.016, color: '#e4d3b2', alpha: 0.66 },
  track: { order: 5, widthKm: 0.012, color: '#c4ae86', alpha: 0.58 },
  ferry: { order: 6, widthKm: 0.02, color: '#8fcdf0', alpha: 0.62 },
  pier: { order: 7, widthKm: 0.018, color: '#c8bfae', alpha: 0.75 },
};
const PATH_STYLE_ORDER = ['footway', 'cycleway', 'path', 'steps', 'pedestrian', 'track', 'ferry', 'pier'];

const WATER_VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec2 aUv;
uniform sampler2D uHeight;
uniform mat4 uViewProj;
uniform vec2 uDomainKm;
uniform float uExag;
uniform float uLiftKm;
out vec3 vWorld;
void main() {
  vec2 xy = aUv * uDomainKm;
  float h = textureLod(uHeight, aUv, 0.0).r;
  vWorld = vec3(xy, h * 0.001 * uExag + uLiftKm);
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;
const WATER_FRAGMENT = `#version 300 es
precision highp float;
in vec3 vWorld;
uniform vec3 uCameraPos;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uOpacity;
out vec4 outColor;
uniform sampler2D uHeight;
uniform vec2 uDomainKm;
uniform float uExag;
${TERRAIN_OCCLUSION_FRAGMENT}
void main() {
  if (terrainOccluded(vWorld) > 0.5) discard;
  float dist = distance(vWorld, uCameraPos);
  float fog = clamp(1.0 - exp(-dist * uFogDensity), 0.0, 0.7);
  vec3 c = vec3(0.06, 0.22, 0.35);
  outColor = vec4(mix(c, uFogColor, fog * 0.55), 0.93 * uOpacity);
}`;
const RIBBON_VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec2 aUv;
layout(location=1) in vec2 aOff;
layout(location=2) in float aArc;
uniform sampler2D uHeight;
uniform mat4 uViewProj;
uniform vec2 uDomainKm;
uniform float uExag;
uniform float uWidthScale;
uniform float uHeightLod;
uniform float uLiftKm;
out float vArc;
out vec3 vWorld;
void main() {
  vec2 xy = aUv * uDomainKm + aOff * uWidthScale;
  vec2 uv = clamp(xy / uDomainKm, 0.0, 1.0);
  float h = textureLod(uHeight, uv, uHeightLod).r;
  vWorld = vec3(xy, h * 0.001 * uExag + uLiftKm);
  vArc = aArc;
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;
const RIBBON_FRAGMENT = `#version 300 es
precision highp float;
in float vArc;
in vec3 vWorld;
uniform vec4 uColor;
uniform vec3 uCameraPos;
uniform vec3 uFogColor;
uniform float uFogDensity;
out vec4 outColor;
uniform sampler2D uHeight;
uniform vec2 uDomainKm;
uniform float uExag;
${TERRAIN_OCCLUSION_FRAGMENT}
void main() {
  if (terrainOccluded(vWorld) > 0.5) discard;
  float dist = distance(vWorld, uCameraPos);
  float fog = clamp(1.0 - exp(-dist * uFogDensity), 0.0, 0.7);
  outColor = vec4(mix(uColor.rgb, uFogColor, fog * 0.55), uColor.a);
}`;

const BUILDING_VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec2 aUv;
layout(location=1) in vec3 aNormal;
layout(location=2) in float aHeight;
layout(location=3) in float aTint;
layout(location=4) in vec3 aColor;
uniform sampler2D uHeight;
uniform mat4 uViewProj;
uniform vec2 uDomainKm;
uniform float uExag;
uniform float uLiftKm;
out vec3 vNormal;
out float vTint;
out vec3 vWorld;
out float vGround;
out vec3 vColor;
void main() {
  vec2 xy = aUv * uDomainKm;
  vec2 uv = clamp(aUv, 0.0, 1.0);
  float ground = textureLod(uHeight, uv, 0.0).r * 0.001 * uExag;
  vWorld = vec3(xy, ground + aHeight * uExag * 0.85 + uLiftKm);
  vNormal = aNormal;
  vTint = aTint;
  vGround = ground;
  vColor = aColor;
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;
const BUILDING_FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal;
in float vTint;
in vec3 vWorld;
in float vGround;
in vec3 vColor;
uniform vec3 uSun;
uniform vec3 uCameraPos;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uExag;
uniform float uOpacity;
out vec4 outColor;
uniform sampler2D uHeight;
uniform vec2 uDomainKm;
${TERRAIN_OCCLUSION_FRAGMENT}
void main() {
  if (terrainOccluded(vWorld) > 0.5) discard;
  vec3 n = normalize(vNormal);
  float lambert = 0.5 + 0.5 * abs(dot(n, normalize(uSun)));
  float roof = smoothstep(0.5, 0.9, n.z);
  vec3 wallCool = vec3(0.63, 0.67, 0.72);
  vec3 wallWarm = vec3(0.71, 0.65, 0.55);
  vec3 base = dot(vColor, vec3(1.0)) > 0.05 ? vColor : mix(wallCool, wallWarm, vTint);
  base = mix(base, base * 1.12 + vec3(0.02), roof);
  vec3 lit = base * (0.5 + 0.62 * lambert);
  // Occlusion / contact au sol : le pied des murs s'assombrit légèrement.
  vec3 V = normalize(uCameraPos - vWorld);
  float above = max(0.0, vWorld.z - vGround);
  float contact = smoothstep(0.0, 0.0014 * max(1.0, uExag), above);
  lit *= mix(0.52, 1.0, contact) * mix(1.0, 0.7, roof * 0.0);
  // Contour d'occlusion : les faces rasantes (silhouette du bâtiment) sont assombries pour
  // détacher l'objet du terrain qu'il masque.
  float rim = pow(1.0 - clamp(abs(dot(n, V)), 0.0, 1.0), 2.0);
  lit *= 1.0 - 0.24 * rim * (1.0 - roof * 0.55);
  float dist = distance(vWorld, uCameraPos);
  float fog = clamp(1.0 - exp(-dist * uFogDensity), 0.0, 0.7);
  outColor = vec4(mix(lit, uFogColor, fog * 0.55), uOpacity);
}`;

interface Range { layer: 'water' | 'road' | 'rail' | 'path' | 'bridgeRoad' | 'bridgeRail'; style: string; pass: string; order: number; color: [number, number, number, number]; widthKm: number; start: number; count: number }

function pushRibbon(out: number[], flat: number[], widthKm: number, domain: DetailDomain): number {
  const half = widthKm / 2, cap = half * 0.65;
  let arc = 0;
  const start = out.length / 5;
  const n = flat.length / 2;
  for (let i = 0; i + 1 < n; i++) {
    const x0 = (flat[i * 2] - domain.west) * domain.kLon, y0 = (flat[i * 2 + 1] - domain.south) * domain.kLat;
    const x1 = (flat[i * 2 + 2] - domain.west) * domain.kLon, y1 = (flat[i * 2 + 3] - domain.south) * domain.kLat;
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
    if (len < 1e-7) continue;
    const ux = dx / len, uy = dy / len, nx = -uy * half, ny = ux * half, ex = ux * cap, ey = uy * cap;
    const ax = x0 - ex, ay = y0 - ey, bx = x1 + ex, by = y1 + ey;
    const axu = ax / domain.widthKm, ayv = ay / domain.heightKm, bxu = bx / domain.widthKm, byv = by / domain.heightKm;
    // Triangle 1 : A+n, A-n, B+n ; triangle 2 : A-n, B-n, B+n
    out.push(axu, ayv, nx, ny, arc, axu, ayv, -nx, -ny, arc, bxu, byv, nx, ny, arc + len);
    out.push(axu, ayv, -nx, -ny, arc, bxu, byv, -nx, -ny, arc + len, bxu, byv, nx, ny, arc + len);
    arc += len;
  }
  return out.length / 5 - start;
}

export class DetailLayer {
  private gl!: WebGL2RenderingContext;
  private domain!: DetailDomain;
  private notify: (message: string) => void = () => {};
  private program!: WebGLProgram;
  private uniforms!: UniformMap;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private waterProgram!: WebGLProgram;
  private waterUniforms!: UniformMap;
  private waterVao: WebGLVertexArrayObject | null = null;
  private waterVbo: WebGLBuffer | null = null;
  private waterCount = 0;
  private waterPolygons = 0;
  private buildingProgram!: WebGLProgram;
  private buildingUniforms!: UniformMap;
  private buildingVao: WebGLVertexArrayObject | null = null;
  private buildingVbo: WebGLBuffer | null = null;
  private buildingCount = 0;
  private buildingTotal = 0;
  private buildingMaxEdgeKm = 0;
  private ranges: Range[] = [];
  private active = false;
  private loading = false;
  private error: string | null = null;
  private loadedZoom: number | null = null;
  private loadedBBox: [number, number, number, number] | null = null;
  private requestedZoom: number | null = null;
  private token = 0;
  private retryAfter = 0;
  private lastErrorAt = 0;
  private roadLines = 0;
  private railLines = 0;
  private pathLines = 0;
  private bridgeLines = 0;
  private waterwayLines = 0;
  labelList: DetailLabel[] = [];
  private ready = false;
  private buildingLook = new Map<string, { roof: [number, number, number]; wall: [number, number, number]; h?: number }>();

  /** Charge les couleurs de toiture/façade échantillonnées (data/3d-model/buildings.json) ; repli procédural sinon. */
  setBuildingColors(data: { buildings?: Array<{ lon: number; lat: number; roof?: number[]; wall?: number[]; h?: number }> } | null): void {
    this.buildingLook.clear();
    for (const b of data?.buildings ?? []) {
      if (!Array.isArray(b.roof) || !Array.isArray(b.wall)) continue;
      const key = `${b.lon.toFixed(4)},${b.lat.toFixed(4)}`;
      this.buildingLook.set(key, { roof: [b.roof[0], b.roof[1], b.roof[2]], wall: [b.wall[0], b.wall[1], b.wall[2]], h: Number.isFinite(Number(b.h)) ? Number(b.h) : undefined });
    }
  }

  init(gl: WebGL2RenderingContext, domain: DetailDomain, notify: (message: string) => void): void {
    this.gl = gl;
    this.domain = domain;
    this.notify = notify;
    this.program = createProgram(gl, RIBBON_VERTEX, RIBBON_FRAGMENT, 'detail-ribbon');
    this.uniforms = getUniforms(gl, this.program, ['uHeight', 'uViewProj', 'uDomainKm', 'uExag', 'uWidthScale', 'uHeightLod', 'uLiftKm', 'uColor', 'uCameraPos', 'uFogColor', 'uFogDensity']);
    this.waterProgram = createProgram(gl, WATER_VERTEX, WATER_FRAGMENT, 'detail-water');
    this.waterUniforms = getUniforms(gl, this.waterProgram, ['uHeight', 'uViewProj', 'uDomainKm', 'uExag', 'uLiftKm', 'uCameraPos', 'uFogColor', 'uFogDensity', 'uOpacity']);
    this.buildingProgram = createProgram(gl, BUILDING_VERTEX, BUILDING_FRAGMENT, 'detail-building');
    this.buildingUniforms = getUniforms(gl, this.buildingProgram, ['uHeight', 'uViewProj', 'uDomainKm', 'uExag', 'uLiftKm', 'uSun', 'uCameraPos', 'uFogColor', 'uFogDensity', 'uOpacity']);
    this.ready = true;
  }

  get labels(): DetailLabel[] { return this.active ? this.labelList : []; }
  /** Vrai si l'emprise chargée couvre entièrement le rectangle donné (degres). */
  covers(bbox: [number, number, number, number] | null): boolean {
    return Boolean(this.active && this.loadedBBox && bbox && rectContains(this.loadedBBox, bbox));
  }
  get drawable(): boolean { return this.active && this.ranges.length > 0; }
  isLoading(): boolean { return this.loading; }

  /** À appeler quand la caméra est stable : demande le détail si la zone requise n'est pas déjà couverte. */
  update(req: DetailRequest): void {
    if (!this.ready) return;
    if (req.zoom == null || !req.fetchBBox || !req.requiredBBox) { this.active = false; return; }
    if (this.loadedZoom === req.zoom && this.loadedBBox && rectContains(this.loadedBBox, req.requiredBBox)) { this.active = true; return; }
    const now = performance.now();
    if (this.loading && this.requestedZoom === req.zoom) return;
    if (req.zoom !== this.requestedZoom) { this.token++; this.loading = false; }
    if (now < this.retryAfter) { if (this.loadedZoom !== req.zoom) this.active = false; return; }
    this.request(req.zoom, req.fetchBBox);
  }

  private request(zoom: number, bbox: [number, number, number, number]): void {
    const token = ++this.token;
    this.loading = true;
    this.requestedZoom = zoom;
    const url = `/api/detail?z=${zoom}&bbox=${bbox.map((v) => v.toFixed(6)).join(',')}`;
    (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) {
          let detail = `HTTP ${res.status}`;
          try { const j = await res.json(); if (j?.error) detail = j.error; } catch { /* ignore */ }
          throw new Error(detail);
        }
        const data = await res.json();
        if (token !== this.token) return;
        this.buildGeometry(data, bbox, zoom);
        this.error = null;
        this.lastErrorAt = 0;
      } catch (err) {
        if (token !== this.token) return;
        this.error = (err as Error)?.message || String(err);
        this.retryAfter = performance.now() + 8000;
        if (performance.now() - this.lastErrorAt > 12000) {
          this.lastErrorAt = performance.now();
          this.notify(`Détail des rues indisponible : ${this.error}`);
        }
      } finally {
        if (token === this.token) this.loading = false;
      }
    })();
  }

  private buildGeometry(data: any, bbox: [number, number, number, number], zoom: number): void {
    const verts: number[] = [];
    const ranges: Range[] = [];
    const roads: Record<string, number[][]> = {};
    for (const [cls, lines] of Object.entries<any>(data.roads || {})) {
      const style = DETAIL_CLASS_ALIASES[cls] || cls;
      if (!ROAD_STYLES[style]) continue;
      (roads[style] ??= []).push(...lines);
    }
    const waterways: Record<string, number[][]> = {};
    for (const [cls, lines] of Object.entries<any>(data.waterways || {})) {
      if (!WATER_STYLES[cls]) continue;
      (waterways[cls] ??= []).push(...lines);
    }
    let roadLines = 0, waterLines = 0;
    // Rivières et ruisseaux d'abord.
    for (const style of WATER_STYLE_ORDER) {
      const lines = waterways[style]; if (!lines?.length) continue;
      const st = WATER_STYLES[style];
      const start = verts.length / 5;
      for (const flat of lines) pushRibbon(verts, flat, st.widthKm, this.domain);
      const count = verts.length / 5 - start; waterLines += lines.length;
      if (count > 0) ranges.push({ layer: 'water', style, pass: 'fill', order: st.order, color: hexToRgba(st.color, st.alpha), widthKm: st.widthKm, start, count });
    }
    // Routes : tous les contours, puis tous les remplissages.
    for (const pass of ['casing', 'fill'] as const) {
      for (const style of ROAD_STYLE_ORDER) {
        const lines = roads[style]; if (!lines?.length) continue;
        const st = ROAD_STYLES[style];
        const widthKm = pass === 'casing' ? st.widthKm + 2 * st.casingKm : st.widthKm;
        const start = verts.length / 5;
        for (const flat of lines) pushRibbon(verts, flat, widthKm, this.domain);
        const count = verts.length / 5 - start; if (pass === 'fill') roadLines += lines.length;
        if (count > 0) ranges.push({ layer: 'road', style, pass, order: st.order, color: hexToRgba(pass === 'casing' ? st.casing : st.fill, 1), widthKm, start, count });
      }
    }
    // Chemins de fer : contours sombres + remplissage clair.
    const rails: Record<string, number[][]> = {};
    for (const [cls, lines] of Object.entries<any>(data.railways || {})) {
      const style = RAIL_STYLES[cls] ? cls : 'rail';
      (rails[style] ??= []).push(...lines);
    }
    let railLines = 0;
    for (const pass of ['casing', 'fill'] as const) {
      for (const style of RAIL_STYLE_ORDER) {
        const lines = rails[style]; if (!lines?.length) continue;
        const st = RAIL_STYLES[style];
        const widthKm = pass === 'casing' ? st.widthKm + 2 * st.casingKm : st.widthKm;
        const start = verts.length / 5;
        for (const flat of lines) pushRibbon(verts, flat, widthKm, this.domain);
        const count = verts.length / 5 - start; if (pass === 'fill') railLines += lines.length;
        if (count > 0) ranges.push({ layer: 'rail', style, pass, order: st.order, color: hexToRgba(pass === 'casing' ? st.casing : st.fill, 1), widthKm, start, count });
      }
    }
    // Sentiers, voies piétonnes/cyclables, traversiers et quais (z13+).
    let pathLines = 0;
    if (zoom >= 13) {
      const paths: Record<string, number[][]> = {};
      for (const [cls, lines] of Object.entries<any>(data.paths || {})) {
        if (!PATH_STYLES[cls]) continue;
        (paths[cls] ??= []).push(...lines);
      }
      for (const style of PATH_STYLE_ORDER) {
        const lines = paths[style]; if (!lines?.length) continue;
        const st = PATH_STYLES[style];
        const start = verts.length / 5;
        for (const flat of lines) pushRibbon(verts, flat, st.widthKm, this.domain);
        const count = verts.length / 5 - start; pathLines += lines.length;
        if (count > 0) ranges.push({ layer: 'path', style, pass: 'fill', order: st.order, color: hexToRgba(st.color, st.alpha), widthKm: st.widthKm, start, count });
      }
    }
    // Ponts : mêmes styles que routes/rails, mais dessinés surélevés au-dessus des cours d'eau.
    let bridgeLines = 0;
    if (data.bridges && typeof data.bridges === 'object') {
      const bridgeRoads: Record<string, number[][]> = {};
      const bridgeRails: Record<string, number[][]> = {};
      for (const [key, lines] of Object.entries<any>(data.bridges)) {
        if (!Array.isArray(lines) || !lines.length) continue;
        const sep = key.indexOf(':');
        const net = key.slice(0, sep), cls = key.slice(sep + 1);
        if (net === 'road') {
          const style = DETAIL_CLASS_ALIASES[cls] || cls;
          if (ROAD_STYLES[style]) (bridgeRoads[style] ??= []).push(...lines);
        } else if (net === 'rail') {
          const style = RAIL_STYLES[cls] ? cls : 'rail';
          (bridgeRails[style] ??= []).push(...lines);
        }
      }
      for (const pass of ['casing', 'fill'] as const) {
        for (const style of ROAD_STYLE_ORDER) {
          const lines = bridgeRoads[style]; if (!lines?.length) continue;
          const st = ROAD_STYLES[style];
          const widthKm = pass === 'casing' ? st.widthKm + 2 * st.casingKm : st.widthKm;
          const start = verts.length / 5;
          for (const flat of lines) pushRibbon(verts, flat, widthKm, this.domain);
          const count = verts.length / 5 - start; if (pass === 'fill') bridgeLines += lines.length;
          if (count > 0) ranges.push({ layer: 'bridgeRoad', style, pass, order: st.order, color: hexToRgba(pass === 'casing' ? st.casing : st.fill, 1), widthKm, start, count });
        }
      }
      for (const pass of ['casing', 'fill'] as const) {
        for (const style of RAIL_STYLE_ORDER) {
          const lines = bridgeRails[style]; if (!lines?.length) continue;
          const st = RAIL_STYLES[style];
          const widthKm = pass === 'casing' ? st.widthKm + 2 * st.casingKm : st.widthKm;
          const start = verts.length / 5;
          for (const flat of lines) pushRibbon(verts, flat, widthKm, this.domain);
          const count = verts.length / 5 - start;
          if (count > 0) ranges.push({ layer: 'bridgeRail', style, pass, order: st.order, color: hexToRgba(pass === 'casing' ? st.casing : st.fill, 1), widthKm, start, count });
        }
      }
    }

    // Bâtiments 3D : murs extrudés + toiture, hauteur `render_height` OpenMapTiles (z13+).
    // Un même élément `building` peut contenir plusieurs anneaux disjoints (complexe, campus) :
    // on regroupable chaque anneau extérieur avec ses seuls trous contenus, sinon earcut reliait
    // des anneaux distants et produisait des toits/toiles étirés à travers la ville.
    const buildingVerts: number[] = [];
    let buildingTotal = 0;
    let buildingMaxEdgeKm = 0;
    const COLORLESS: [number, number, number] = [0, 0, 0];
    const rawBuildings = zoom >= 13 && Array.isArray(data.buildings) ? data.buildings : [];
    const MAX_BUILDINGS = 12000;
    const MAX_BUILDING_VERTS = 520000;
    const ringAbsArea = (km: number[]): number => {
      let a = 0; const n = km.length / 2;
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += km[i * 2] * km[j * 2 + 1] - km[j * 2] * km[i * 2 + 1]; }
      return Math.abs(a) / 2;
    };
    const pointInRing = (x: number, y: number, ring: number[]): boolean => {
      let inside = false; const n = ring.length / 2;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = ring[i * 2], yi = ring[i * 2 + 1], xj = ring[j * 2], yj = ring[j * 2 + 1];
        if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)) inside = !inside;
      }
      return inside;
    };
    const ringBounds = (km: number[]) => {
      let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
      for (let i = 0; i < km.length; i += 2) { if (km[i] < w) w = km[i]; if (km[i] > e) e = km[i]; if (km[i + 1] < s) s = km[i + 1]; if (km[i + 1] > n) n = km[i + 1]; }
      return [w, s, e, n] as [number, number, number, number];
    };
    for (const b of rawBuildings) {
      if (buildingTotal >= MAX_BUILDINGS || buildingVerts.length / 10 > MAX_BUILDING_VERTS) break;
      if (!b || !Array.isArray(b.rings) || !b.rings.length || b.rings.length > 24) continue;
      let ringPts = 0; for (const r of b.rings) ringPts += Array.isArray(r) ? r.length / 2 : 0;
      if (ringPts > 600) continue;
      const osmH = Math.max(0, Number(b.h) || 5);
      const osmMh = Math.max(0, Number(b.mh) || 0);
      const d = this.domain;
      const kmRings: { km: number[]; area: number; bbox: [number, number, number, number] }[] = [];
      for (const flat of b.rings) {
        if (!Array.isArray(flat) || flat.length < 6) continue;
        let n = Math.floor(flat.length / 2);
        if (n > 1 && flat[0] === flat[(n - 1) * 2] && flat[1] === flat[(n - 1) * 2 + 1]) n--;
        if (n < 3) continue;
        // plafonne chaque contour à ~110 sommets
        const step = n > 120 ? Math.ceil(n / 110) : 1;
        const km: number[] = [];
        for (let i = 0; i < n; i += step) km.push((flat[i * 2] - d.west) * d.kLon, (flat[i * 2 + 1] - d.south) * d.kLat);
        if (km.length < 6) continue;
        kmRings.push({ km, area: ringAbsArea(km), bbox: ringBounds(km) });
      }
      if (!kmRings.length) continue;
      // Les anneaux les plus grands d'abord ; un anneau contenu dans un autre devient son trou.
      kmRings.sort((a, b2) => b2.area - a.area);
      const outers: { km: number[]; holes: number[][]; bbox: [number, number, number, number]; area: number }[] = [];
      for (const ring of kmRings) {
        const px = ring.km[0], py = ring.km[1];
        let parent: typeof outers[number] | null = null;
        for (const outer of outers) { // outers triés du plus grand au plus petit : le dernier contenant est le plus serré
          const bb = outer.bbox;
          if (px < bb[0] || px > bb[2] || py < bb[1] || py > bb[3]) continue;
          if (pointInRing(px, py, outer.km)) parent = outer;
        }
        if (parent) parent.holes.push(ring.km);
        else outers.push({ km: ring.km, holes: [], bbox: ring.bbox, area: ring.area });
      }
      for (const poly of outers) {
        if (buildingTotal >= MAX_BUILDINGS || buildingVerts.length / 10 > MAX_BUILDING_VERTS) break;
        const spanKm = Math.max(poly.bbox[2] - poly.bbox[0], poly.bbox[3] - poly.bbox[1]);
        if (spanKm > 0.6) continue; // anneau aberrant (> 600 m) ignoré
        const tint = Math.abs(Math.sin(poly.km[0] * 12.9898 + poly.km[1] * 78.233) * 43758.5453) % 1;
        // Couleur réelle de toiture/façade si le bâtiment appartient à la zone modèle 3D.
        let clon = 0, clat = 0; const cn = poly.km.length / 2;
        for (let i = 0; i < cn; i++) { clon += poly.km[i * 2]; clat += poly.km[i * 2 + 1]; }
        clon = d.west + (clon / cn) / d.kLon; clat = d.south + (clat / cn) / d.kLat;
        const look = this.buildingLook.get(`${clon.toFixed(4)},${clat.toFixed(4)}`);
        const wallCol = look ? look.wall : COLORLESS;
        const roofCol = look ? look.roof : COLORLESS;
        const hMeters = look?.h && Number.isFinite(look.h) ? Math.min(220, Math.max(1, look.h)) : osmH;
        const hKm = hMeters / 1000;
        const mhKm = Math.min(hKm, osmMh / 1000);
        let added = false;
        const allRings = [poly.km, ...poly.holes];
        for (const km of allRings) {
          const n = km.length / 2;
          for (let i = 0; i < n; i++) {
            const ax = km[i * 2], ay = km[i * 2 + 1];
            const bx = km[((i + 1) % n) * 2], by = km[((i + 1) % n) * 2 + 1];
            const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
            if (len < 1e-5) continue;
            const nx = -dy / len, ny = dx / len;
            const au = ax / d.widthKm, av = ay / d.heightKm, bu = bx / d.widthKm, bv = by / d.heightKm;
            const pushB = (u: number, v: number, h: number) => buildingVerts.push(u, v, nx, ny, 0, h, tint, wallCol[0], wallCol[1], wallCol[2]);
            pushB(au, av, mhKm); pushB(bu, bv, mhKm); pushB(bu, bv, hKm);
            pushB(au, av, mhKm); pushB(bu, bv, hKm); pushB(au, av, hKm);
            added = true;
          }
        }
        const flatKm: number[] = [...poly.km];
        const holes: number[] = [];
        for (const hole of poly.holes) { holes.push(flatKm.length / 2); flatKm.push(...hole); }
        const tri = earcut(flatKm, holes, 2);
        for (let t = 0; t < tri.length; t++) {
          const idx = tri[t];
          buildingVerts.push(flatKm[idx * 2] / d.widthKm, flatKm[idx * 2 + 1] / d.heightKm, 0, 0, 1, hKm, tint, roofCol[0], roofCol[1], roofCol[2]);
        }
        // Métrique de non-régression : une toiture ne doit jamais relier des anneaux distants.
        for (let t = 0; t + 2 < tri.length; t += 3) {
          for (let k = 0; k < 3; k++) {
            const a = tri[t + k], b2 = tri[t + ((k + 1) % 3)];
            const edge = Math.hypot(flatKm[a * 2] - flatKm[b2 * 2], flatKm[a * 2 + 1] - flatKm[b2 * 2 + 1]);
            if (edge > buildingMaxEdgeKm) buildingMaxEdgeKm = edge;
          }
        }
        if (added || tri.length) buildingTotal++;
      }
    }

    // Polygones d'eau détaillés (lacs, rivières, bassins) triangulés avec earcut.
    const waterVerts: number[] = [];
    let waterPolygons = 0;
    for (const rings of Array.isArray(data.water) ? data.water : []) {
      if (!Array.isArray(rings) || !rings.length) continue;
      const coords: number[] = [];
      const holes: number[] = [];
      let ringIndex = 0;
      for (const flat of rings) {
        if (!Array.isArray(flat) || flat.length < 6) continue;
        let count = Math.floor(flat.length / 2);
        if (count > 1 && flat[0] === flat[(count - 1) * 2] && flat[1] === flat[(count - 1) * 2 + 1]) count--;
        if (count < 3) continue;
        if (ringIndex > 0) holes.push(coords.length / 2);
        for (let i = 0; i < count; i++) {
          coords.push((flat[i * 2] - this.domain.west) * this.domain.kLon, (flat[i * 2 + 1] - this.domain.south) * this.domain.kLat);
        }
        ringIndex++;
      }
      if (coords.length < 6) continue;
      const tri = earcut(coords, holes, 2);
      if (!tri.length) continue;
      waterPolygons++;
      for (const idx of tri) waterVerts.push(coords[idx * 2] / this.domain.widthKm, coords[idx * 2 + 1] / this.domain.heightKm);
    }
    const gl = this.gl;
    this.disposeBuffers();
    this.buildingCount = buildingVerts.length / 7;
    this.buildingTotal = buildingTotal;
    this.buildingMaxEdgeKm = buildingMaxEdgeKm;
    if (this.buildingCount > 0) {
      this.buildingVao = gl.createVertexArray()!;
      gl.bindVertexArray(this.buildingVao);
      this.buildingVbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buildingVbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(buildingVerts), gl.STATIC_DRAW);
      const stride = 40; // 10 floats : uv(2), normal(3), hauteur(1), teinte(1), couleur(3)
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 8);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 20);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 24);
      gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, stride, 28);
      gl.bindVertexArray(null);
    }
    this.waterCount = waterVerts.length / 2;
    this.waterPolygons = waterPolygons;
    if (this.waterCount > 0) {
      this.waterVao = gl.createVertexArray()!;
      gl.bindVertexArray(this.waterVao);
      this.waterVbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.waterVbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(waterVerts), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
      gl.bindVertexArray(null);
    }
    if (verts.length) {
      this.vao = gl.createVertexArray()!;
      gl.bindVertexArray(this.vao);
      this.vbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 20, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 8);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 20, 16);
      gl.bindVertexArray(null);
    }
    this.ranges = ranges;
    this.roadLines = roadLines;
    this.railLines = railLines;
    this.pathLines = pathLines;
    this.bridgeLines = bridgeLines;
    this.waterwayLines = waterLines;
    this.labelList = Array.isArray(data.labels) ? data.labels : [];
    this.loadedZoom = zoom;
    this.loadedBBox = bbox;
    this.active = true;
  }

  private disposeBuffers(): void {
    const gl = this.gl;
    if (!gl) return;
    if (this.vao) { gl.deleteVertexArray(this.vao); this.vao = null; }
    if (this.vbo) { gl.deleteBuffer(this.vbo); this.vbo = null; }
    if (this.waterVao) { gl.deleteVertexArray(this.waterVao); this.waterVao = null; }
    if (this.waterVbo) { gl.deleteBuffer(this.waterVbo); this.waterVbo = null; }
    if (this.buildingVao) { gl.deleteVertexArray(this.buildingVao); this.buildingVao = null; }
    if (this.buildingVbo) { gl.deleteBuffer(this.buildingVbo); this.buildingVbo = null; }
    this.buildingCount = 0;
    this.buildingTotal = 0;
    this.buildingMaxEdgeKm = 0;
  }

  draw(pose: CameraPose, state: AppState, env: RenderEnv, opacity = 1): void {
    if (!this.drawable) return;
    const layerAlpha = Math.max(0, Math.min(1, opacity));
    if (layerAlpha <= 0.001) return;
    const gl = this.gl, u = this.uniforms;
    // À très faible distance, les largeurs continuent de diminuer pour ne pas devenir d'énormes rubans.
    const widthScale = Math.min(1.25, Math.max(0.012, Math.min(1.25, pose.distance / 22), 0.48 * Math.min(1, pose.distance / 4)));
    // Soulèvement minimal (0,7 m au plus près) : les éléments restent posés sur le sol/terrain.
    const lift = Math.min(0.02, Math.max(0.0007, pose.distance * 0.000006));
    const bridgeLift = lift + 0.006; // tabliers de pont ~6 m au-dessus du terrain/plan d'eau
    // Les couches officielles GRHQ/LiDAR (peintes dans le shader du terrain) sont prioritaires :
    // on n'ajoute alors ni polygones d'eau ni ruisseaux OSM par-dessus.
    const officialHydro = Boolean(state.grhq || state.lidar);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, env.heightTex);
    // Bâtiments 3D opaques d'abord (écriture du depth buffer), puis lignes/eau transparentes.
    if (state.buildings3d !== false && this.buildingVao && this.buildingCount > 0) {
      const bu = this.buildingUniforms;
      if (layerAlpha >= 0.999) gl.disable(gl.BLEND); else gl.enable(gl.BLEND);
      gl.depthMask(true);
      gl.useProgram(this.buildingProgram);
      gl.bindVertexArray(this.buildingVao);
      gl.uniform1i(bu.uHeight, 0);
      gl.uniformMatrix4fv(bu.uViewProj, false, pose.viewProj);
      gl.uniform2f(bu.uDomainKm, this.domain.widthKm, this.domain.heightKm);
      gl.uniform1f(bu.uExag, state.exaggeration);
      gl.uniform1f(bu.uLiftKm, lift * 0.15);
      gl.uniform3f(bu.uSun, env.sun[0], env.sun[1], env.sun[2]);
      gl.uniform3f(bu.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
      gl.uniform3f(bu.uFogColor, env.fogColor[0], env.fogColor[1], env.fogColor[2]);
      gl.uniform1f(bu.uFogDensity, env.fogDensity);
      gl.uniform1f(bu.uOpacity, layerAlpha);
      gl.drawArrays(gl.TRIANGLES, 0, this.buildingCount);
      gl.bindVertexArray(null);
    }
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    if (state.water && !officialHydro && this.waterVao && this.waterCount > 0) {
      const wu = this.waterUniforms;
      gl.useProgram(this.waterProgram);
      gl.bindVertexArray(this.waterVao);
      gl.uniform1i(wu.uHeight, 0);
      gl.uniformMatrix4fv(wu.uViewProj, false, pose.viewProj);
      gl.uniform2f(wu.uDomainKm, this.domain.widthKm, this.domain.heightKm);
      gl.uniform1f(wu.uExag, state.exaggeration);
      gl.uniform1f(wu.uLiftKm, lift * 0.5);
      gl.uniform3f(wu.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
      gl.uniform3f(wu.uFogColor, env.fogColor[0], env.fogColor[1], env.fogColor[2]);
      gl.uniform1f(wu.uFogDensity, env.fogDensity);
      gl.uniform1f(wu.uOpacity, layerAlpha);
      gl.drawArrays(gl.TRIANGLES, 0, this.waterCount);
    }
    if (!this.vao) { gl.depthMask(true); return; }
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform1i(u.uHeight, 0);
    gl.uniformMatrix4fv(u.uViewProj, false, pose.viewProj);
    gl.uniform2f(u.uDomainKm, this.domain.widthKm, this.domain.heightKm);
    gl.uniform1f(u.uExag, state.exaggeration);
    gl.uniform1f(u.uWidthScale, widthScale);
    gl.uniform1f(u.uHeightLod, 0);
    gl.uniform3f(u.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
    gl.uniform3f(u.uFogColor, env.fogColor[0], env.fogColor[1], env.fogColor[2]);
    gl.uniform1f(u.uFogDensity, env.fogDensity);
    for (const r of this.ranges) {
      if (r.layer === 'road' && !state.roads) continue;
      if (r.layer === 'bridgeRoad' && !state.roads) continue;
      if (r.layer === 'rail' && state.railways === false) continue;
      if (r.layer === 'bridgeRail' && state.railways === false) continue;
      if (r.layer === 'path' && (state.paths === false || (!state.roads && r.style !== 'ferry'))) continue;
      if (r.layer === 'water' && !(state.water && state.rivers && !officialHydro)) continue;
      const isBridge = r.layer === 'bridgeRoad' || r.layer === 'bridgeRail';
      gl.uniform1f(u.uLiftKm, isBridge ? bridgeLift : lift);
      gl.uniform4f(u.uColor, r.color[0], r.color[1], r.color[2], r.color[3] * layerAlpha);
      gl.drawArrays(gl.TRIANGLES, r.start, r.count);
    }
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  status(): DetailStatus {
    return { active: this.active, loading: this.loading, error: this.error, zoom: this.loadedZoom, roadLines: this.roadLines, railLines: this.railLines, pathLines: this.pathLines, bridgeLines: this.bridgeLines, waterwayLines: this.waterwayLines, waterPolygons: this.waterPolygons, buildings: this.buildingTotal, maxBuildingEdgeKm: Math.round(this.buildingMaxEdgeKm * 1000) / 1000, labels: this.labelList.length, rect: this.loadedBBox };
  }

  dispose(): void {
    this.disposeBuffers();
    if (this.gl) { this.gl.deleteProgram(this.program); this.gl.deleteProgram(this.waterProgram); this.gl.deleteProgram(this.buildingProgram); }
    this.ready = false;
  }
}
