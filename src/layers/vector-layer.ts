import { createProgram, getUniforms, hexToRgba, type UniformMap } from '../engine/gl';
import { TERRAIN_OCCLUSION_FRAGMENT } from './terrain-occlusion';
import type { CameraPose } from '../core/camera';
import type { AppState, LineRange, VectorPackMeta } from '../types';
import { fetchHmpk } from '../sources/dataset';
import { hmpkSection } from '../sources/hmpk';
import type { Vec3 } from '../core/math';

export interface RenderEnv {
  heightTex: WebGLTexture;
  sun: Vec3;
  fogColor: Vec3;
  fogDensity: number;
  time: number;
}

export interface GpuPack {
  zoom: number;
  meta: VectorPackMeta;
  lineVao: WebGLVertexArrayObject;
  lineVertexCount: number;
  bytes: number;
  buffers: WebGLBuffer[];
}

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
  float z = h * 0.001 * uExag + uLiftKm;
  vWorld = vec3(xy, z);
  vArc = aArc;
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

const RIBBON_FRAGMENT = `#version 300 es
precision highp float;
in float vArc;
in vec3 vWorld;
uniform vec4 uColor;
uniform float uDashOn;
uniform float uDashOff;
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
  if (uDashOn > 0.0) {
    float t = mod(vArc, uDashOn + uDashOff);
    if (t > uDashOn) discard;
  }
  float dist = distance(vWorld, uCameraPos);
  float fog = clamp(1.0 - exp(-dist * uFogDensity), 0.0, 0.7);
  vec3 col = mix(uColor.rgb, uFogColor, fog * 0.55);
  outColor = vec4(col, uColor.a);
}`;

export class VectorLayer {
  private gl!: WebGL2RenderingContext;
  private ribbonProgram!: WebGLProgram;
  private ribbonU!: UniformMap;
  private packs = new Map<number, GpuPack>();
  private loading = new Map<number, Promise<void>>();
  private widthKm = 1;
  private heightKm = 1;
  private currentZoom = -1;
  onError: ((message: string) => void) | null = null;

  init(gl: WebGL2RenderingContext, widthKm: number, heightKm: number): void {
    this.gl = gl;
    this.widthKm = widthKm;
    this.heightKm = heightKm;
    this.ribbonProgram = createProgram(gl, RIBBON_VERTEX, RIBBON_FRAGMENT, 'ribbon');
    this.ribbonU = getUniforms(gl, this.ribbonProgram, ['uHeight', 'uViewProj', 'uDomainKm', 'uExag', 'uWidthScale', 'uHeightLod', 'uLiftKm', 'uColor', 'uDashOn', 'uDashOff', 'uCameraPos', 'uFogColor', 'uFogDensity']);
  }

  hasZoom(zoom: number): boolean { return this.packs.has(zoom); }
  isLoading(zoom: number): boolean { return this.loading.has(zoom); }
  loadedZooms(): number[] { return [...this.packs.keys()].sort((a, b) => a - b); }
  getMeta(zoom: number): VectorPackMeta | null { return this.packs.get(zoom)?.meta ?? null; }
  get loadedBytes(): number { let n = 0; for (const p of this.packs.values()) n += p.bytes; return n; }
  getPack(zoom: number): GpuPack | null { return this.packs.get(zoom) ?? null; }

  /** Charge (ou réutilise) le pack GPU d'un zoom. */
  async loadZoom(zoom: number, url: string, onProgress?: (loaded: number, total: number | null) => void): Promise<void> {
    if (this.packs.has(zoom)) return;
    if (this.loading.has(zoom)) return this.loading.get(zoom);
    const task = (async () => {
      const gl = this.gl;
      const { raw, meta } = await fetchHmpk<VectorPackMeta>(url, onProgress);
      const lineVerts = hmpkSection<Float32Array>(raw, 'lineVertices');

      const lineVao = gl.createVertexArray()!;
      gl.bindVertexArray(lineVao);
      const lineVbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, lineVbo);
      gl.bufferData(gl.ARRAY_BUFFER, lineVerts, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 20, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 8);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 20, 16);
      gl.bindVertexArray(null);

      const pack: GpuPack = { zoom, meta, lineVao, lineVertexCount: lineVerts.length / 5, bytes: raw.buffer.byteLength, buffers: [lineVbo] };
      this.packs.set(zoom, pack);
      // Libère les gros tampons JS : les données vivent désormais sur le GPU.
      raw.buffer = new ArrayBuffer(0);
    })().finally(() => { this.loading.delete(zoom); });
    this.loading.set(zoom, task);
    return task;
  }

  /** Ne conserve que les packs proches du zoom actif (mémoire GPU maîtrisée). */
  prune(keep: number[]): void {
    const keepSet = new Set(keep);
    const gl = this.gl;
    for (const [zoom, pack] of this.packs) {
      if (keepSet.has(zoom)) continue;
      gl.deleteVertexArray(pack.lineVao);
      for (const b of pack.buffers) gl.deleteBuffer(b);
      this.packs.delete(zoom);
    }
  }

  private widthScale(pose: CameraPose): number {
    return Math.min(16, Math.max(0.3, pose.distance / 78));
  }

  private liftKm(pose: CameraPose): number {
    return Math.min(0.03, Math.max(0.0006, pose.distance * 0.000004));
  }

  private bindRibbon(pose: CameraPose, state: AppState, env: RenderEnv, zoom: number, widthScale: number, heightLod: number, liftKm: number): void {
    const gl = this.gl, u = this.ribbonU;
    gl.useProgram(this.ribbonProgram);
    gl.uniformMatrix4fv(u.uViewProj, false, pose.viewProj);
    gl.uniform2f(u.uDomainKm, this.widthKm, this.heightKm);
    gl.uniform1f(u.uExag, state.exaggeration);
    gl.uniform1f(u.uWidthScale, widthScale);
    gl.uniform1f(u.uHeightLod, heightLod);
    gl.uniform1f(u.uLiftKm, liftKm);
    gl.uniform3f(u.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
    gl.uniform3f(u.uFogColor, env.fogColor[0], env.fogColor[1], env.fogColor[2]);
    gl.uniform1f(u.uFogDensity, env.fogDensity);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, env.heightTex);
    gl.uniform1i(u.uHeight, 0);
    void zoom;
  }

  private drawRanges(pack: GpuPack, layer: LineRange['layer'], state: AppState, pose: CameraPose, env: RenderEnv, widthScale: number, liftKm: number, opacity = 1): void {
    const gl = this.gl, u = this.ribbonU;
    const meta = pack.meta;
    if (!meta.lines.ranges.some((r) => r.layer === layer)) return;
    gl.bindVertexArray(pack.lineVao);
    for (const range of meta.lines.ranges) {
      if (range.layer !== layer) continue;
      const [r, g, b, a] = hexToRgba(range.color, range.alpha);
      gl.uniform4f(u.uColor, r, g, b, a * Math.max(0, Math.min(1, opacity)));
      if (range.dash) {
        const k = Math.max(widthScale, 1.4) * 0.85;
        gl.uniform1f(u.uDashOn, range.dash[0] * k);
        gl.uniform1f(u.uDashOff, range.dash[1] * k);
      } else {
        gl.uniform1f(u.uDashOn, 0);
        gl.uniform1f(u.uDashOff, 0);
      }
      gl.drawArrays(gl.TRIANGLES, range.start, range.count);
    }
    gl.bindVertexArray(null);
    void state; void pose; void env;
  }

  drawRivers(pack: GpuPack, pose: CameraPose, state: AppState, env: RenderEnv, opacity = 1): void {
    if (!state.water || !state.rivers || opacity <= 0.001) return;
    const gl = this.gl;
    const zoom = pack.zoom;
    const heightLod = Math.max(0, 11 - zoom) * 0.75;
    const lift = this.liftKm(pose) * 0.85;
    const widthScale = this.widthScale(pose);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    this.bindRibbon(pose, state, env, zoom, widthScale, heightLod, lift);
    this.drawRanges(pack, 'river', state, pose, env, widthScale, lift, opacity);
    gl.depthMask(true);
  }

  drawRoads(pack: GpuPack, pose: CameraPose, state: AppState, env: RenderEnv, opacity = 1): void {
    if (!state.roads || opacity <= 0.001) return;
    const gl = this.gl;
    const zoom = pack.zoom;
    const heightLod = Math.max(0, 11 - zoom) * 0.7;
    const lift = this.liftKm(pose) * 1.15;
    const widthScale = this.widthScale(pose);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    this.bindRibbon(pose, state, env, zoom, widthScale, heightLod, lift);
    this.drawRanges(pack, 'road', state, pose, env, widthScale, lift, opacity);
    gl.depthMask(true);
  }

  drawBoundaries(pack: GpuPack, pose: CameraPose, state: AppState, env: RenderEnv, opacity = 1): void {
    if (!state.boundaries || opacity <= 0.001) return;
    const gl = this.gl;
    const zoom = pack.zoom;
    const heightLod = Math.max(0, 11 - zoom) * 0.7;
    const lift = this.liftKm(pose) * 1.55;
    const widthScale = this.widthScale(pose);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    this.bindRibbon(pose, state, env, zoom, widthScale, heightLod, lift);
    this.drawRanges(pack, 'boundary', state, pose, env, widthScale, lift, opacity);
    gl.depthMask(true);
  }

  dispose(): void {
    const gl = this.gl;
    if (gl) {
      for (const p of this.packs.values()) {
        gl.deleteVertexArray(p.lineVao);
        for (const b of p.buffers) gl.deleteBuffer(b);
      }
      gl.deleteProgram(this.ribbonProgram);
    }
    this.packs.clear();
  }
}
