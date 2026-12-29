// Détail vectoriel à la demande (z12/z13/z14) : rues locales, ruisseaux et libellés chargés via /api/detail
// pour la zone autour de la cible. Les géométries sont converties en rubans GPU drapés sur le terrain
// (même principe que VectorLayer) et les libellés sont exposés à BuiltinOverlay (qui donne priorité aux villes).
import { createProgram, getUniforms, hexToRgba, type UniformMap } from '../engine/gl';
import type { CameraPose } from '../core/camera';
import type { AppState } from '../types';
import type { RenderEnv } from './vector-layer';
import { rectContains } from './overlay-layer';
import earcut from 'earcut';

export interface DetailDomain { west: number; south: number; east: number; north: number; kLon: number; kLat: number; widthKm: number; heightKm: number }
export interface DetailLabel { name: string; lon: number; lat: number; cls: string; kind: 'road' | 'water' }
export interface DetailRequest { zoom: number | null; fetchBBox: [number, number, number, number] | null; requiredBBox: [number, number, number, number] | null }
export interface DetailStatus { active: boolean; loading: boolean; error: string | null; zoom: number | null; roadLines: number; waterwayLines: number; waterPolygons: number; labels: number; rect: [number, number, number, number] | null }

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
out vec4 outColor;
void main() {
  float dist = distance(vWorld, uCameraPos);
  float fog = clamp(1.0 - exp(-dist * uFogDensity), 0.0, 0.7);
  vec3 c = vec3(0.06, 0.22, 0.35);
  outColor = vec4(mix(c, uFogColor, fog * 0.55), 0.93);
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
void main() {
  float dist = distance(vWorld, uCameraPos);
  float fog = clamp(1.0 - exp(-dist * uFogDensity), 0.0, 0.7);
  outColor = vec4(mix(uColor.rgb, uFogColor, fog * 0.55), uColor.a);
}`;

interface Range { layer: 'water' | 'road'; style: string; pass: string; order: number; color: [number, number, number, number]; widthKm: number; start: number; count: number }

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
  private waterwayLines = 0;
  labelList: DetailLabel[] = [];
  private ready = false;

  init(gl: WebGL2RenderingContext, domain: DetailDomain, notify: (message: string) => void): void {
    this.gl = gl;
    this.domain = domain;
    this.notify = notify;
    this.program = createProgram(gl, RIBBON_VERTEX, RIBBON_FRAGMENT, 'detail-ribbon');
    this.uniforms = getUniforms(gl, this.program, ['uHeight', 'uViewProj', 'uDomainKm', 'uExag', 'uWidthScale', 'uHeightLod', 'uLiftKm', 'uColor', 'uCameraPos', 'uFogColor', 'uFogDensity']);
    this.waterProgram = createProgram(gl, WATER_VERTEX, WATER_FRAGMENT, 'detail-water');
    this.waterUniforms = getUniforms(gl, this.waterProgram, ['uHeight', 'uViewProj', 'uDomainKm', 'uExag', 'uLiftKm', 'uCameraPos', 'uFogColor', 'uFogDensity']);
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
        const res = await fetch(url, { cache: 'no-store' });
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
  }

  draw(pose: CameraPose, state: AppState, env: RenderEnv): void {
    if (!this.drawable) return;
    const gl = this.gl, u = this.uniforms;
    const widthScale = Math.min(1.25, Math.max(0.48, pose.distance / 22));
    const lift = Math.min(0.16, Math.max(0.022, pose.distance * 0.000055));
    // Les couches officielles GRHQ/LiDAR (peintes dans le shader du terrain) sont prioritaires :
    // on n'ajoute alors ni polygones d'eau ni ruisseaux OSM par-dessus.
    const officialHydro = Boolean(state.grhq || state.lidar);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, env.heightTex);
    if (state.water && !officialHydro && this.waterVao && this.waterCount > 0) {
      const wu = this.waterUniforms;
      gl.useProgram(this.waterProgram);
      gl.bindVertexArray(this.waterVao);
      gl.uniform1i(wu.uHeight, 0);
      gl.uniformMatrix4fv(wu.uViewProj, false, pose.viewProj);
      gl.uniform2f(wu.uDomainKm, this.domain.widthKm, this.domain.heightKm);
      gl.uniform1f(wu.uExag, state.exaggeration);
      gl.uniform1f(wu.uLiftKm, lift * 0.9);
      gl.uniform3f(wu.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
      gl.uniform3f(wu.uFogColor, env.fogColor[0], env.fogColor[1], env.fogColor[2]);
      gl.uniform1f(wu.uFogDensity, env.fogDensity);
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
    gl.uniform1f(u.uLiftKm, lift);
    gl.uniform3f(u.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
    gl.uniform3f(u.uFogColor, env.fogColor[0], env.fogColor[1], env.fogColor[2]);
    gl.uniform1f(u.uFogDensity, env.fogDensity);
    for (const r of this.ranges) {
      if (r.layer === 'road' && !state.roads) continue;
      if (r.layer === 'water' && !(state.water && state.rivers && !officialHydro)) continue;
      gl.uniform4f(u.uColor, r.color[0], r.color[1], r.color[2], r.color[3]);
      gl.drawArrays(gl.TRIANGLES, r.start, r.count);
    }
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  status(): DetailStatus {
    return { active: this.active, loading: this.loading, error: this.error, zoom: this.loadedZoom, roadLines: this.roadLines, waterwayLines: this.waterwayLines, waterPolygons: this.waterPolygons, labels: this.labelList.length, rect: this.loadedBBox };
  }

  dispose(): void {
    this.disposeBuffers();
    if (this.gl) { this.gl.deleteProgram(this.program); this.gl.deleteProgram(this.waterProgram); }
    this.ready = false;
  }
}
