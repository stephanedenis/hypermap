// Végétation 3D reconstituée : arbres instanciés (billboards procéduraux feuillu/conifère) à partir du modèle
// multi-sources data/3d-model/vegetation.json (orthomosaïque fusionnée + modèle de scène + MNT).
// Paramétrable : densité (filtrage par rang), échelle de hauteur, opacité (calque), activable/désactivable.
import { createProgram, getUniforms, type UniformMap } from '../engine/gl';
import type { CameraPose } from '../core/camera';
import type { AppState } from '../types';
import type { RenderEnv } from './vector-layer';
import { TERRAIN_OCCLUSION_FRAGMENT } from './terrain-occlusion';

export interface VegetationDomain { west: number; south: number; east: number; north: number; widthKm: number; heightKm: number }
export interface VegetationStatus { loaded: boolean; loading: boolean; error: string | null; count: number; bbox: [number, number, number, number] | null }

interface TreeInstance { lon: number; lat: number; heightM: number; radiusM: number; species?: string; rank?: number; conf?: number }
interface VegetationData { bboxWgs84?: { west: number; south: number; east: number; north: number }; trees?: TreeInstance[] }

const VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec2 aCorner;
layout(location=1) in vec2 aPos;
layout(location=2) in vec2 aSize;
layout(location=3) in vec2 aSeed;
layout(location=4) in vec2 aType;
uniform sampler2D uHeight;
uniform mat4 uViewProj;
uniform vec2 uDomainKm;
uniform float uExag;
uniform float uHeightScale;
uniform float uDensity;
uniform vec3 uCameraPos;
out vec2 vUv;
out vec3 vWorld;
out vec3 vColor;
out float vSpecies;
out float vSeed;
void main() {
  if (aSeed.y > uDensity) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUv = vec2(0.0); vWorld = vec3(0.0); vColor = vec3(0.0); vSpecies = 0.0; vSeed = 0.0;
    return;
  }
  vec2 uv = clamp(aPos / uDomainKm, 0.0, 1.0);
  float ground = textureLod(uHeight, uv, 0.0).r * 0.001 * uExag + 0.0008;
  vec3 base = vec3(aPos, ground);
  vec2 toCam = uCameraPos.xy - base.xy;
  float d = length(toCam);
  vec2 dir = d > 1e-6 ? toCam / d : vec2(0.0, 1.0);
  vec3 right = vec3(dir.y, -dir.x, 0.0);
  float height = aSize.x * uHeightScale;
  float width = aSize.y * 2.0 * uHeightScale;
  vec3 world = base + right * (aCorner.x * width) + vec3(0.0, 0.0, 1.0) * (aCorner.y * height);
  vUv = vec2(aCorner.x + 0.5, aCorner.y);
  vWorld = world;
  vSpecies = aType.x;
  vSeed = aSeed.x;
  vec3 broad = mix(vec3(0.10, 0.29, 0.08), vec3(0.29, 0.48, 0.14), aSeed.x);
  vec3 conif = mix(vec3(0.04, 0.16, 0.08), vec3(0.10, 0.28, 0.11), aSeed.x);
  vColor = mix(broad, conif, step(0.5, aType.x));
  gl_Position = uViewProj * vec4(world, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;
in vec3 vWorld;
in vec3 vColor;
in float vSpecies;
in float vSeed;
uniform vec3 uCameraPos;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uOpacity;
uniform vec3 uSunDir;
out vec4 outColor;
uniform sampler2D uHeight;
uniform vec2 uDomainKm;
uniform float uExag;
${TERRAIN_OCCLUSION_FRAGMENT}
void main() {
  if (terrainOccluded(vWorld) > 0.5) discard;
  float x = vUv.x * 2.0 - 1.0;
  float y = vUv.y;
  float n = sin(y * 23.0 + vSeed * 31.0) * 0.055 + sin(x * 15.0 - vSeed * 17.0) * 0.045;
  bool conifer = vSpecies > 0.5;
  float shape;
  if (conifer) {
    float halfW = mix(0.90, 0.05, smoothstep(0.05, 1.0, y)) + n;
    shape = (y > 0.05 && abs(x) < halfW) ? 1.0 : 0.0;
  } else {
    float r = length(vec2(x / 0.92, (y - 0.62) / 0.38)) + n;
    shape = r < 1.0 ? 1.0 : 0.0;
  }
  float trunk = (y < (conifer ? 0.16 : 0.42) && abs(x) < 0.095) ? 1.0 : 0.0;
  if (max(shape, trunk) < 0.5) discard;
  float shade = 0.64 + 0.30 * clamp(0.5 + x * 0.55, 0.0, 1.0) + 0.12 * max(uSunDir.z, 0.0);
  vec3 col = trunk > 0.5 ? vec3(0.16, 0.11, 0.07) : vColor * shade;
  float dist = distance(vWorld, uCameraPos);
  float fog = clamp(1.0 - exp(-dist * uFogDensity), 0.0, 0.65);
  col = mix(col, uFogColor, fog * 0.6);
  outColor = vec4(col, uOpacity);
}`;

export class VegetationLayer {
  private gl!: WebGL2RenderingContext;
  private domain!: VegetationDomain;
  private notify: (message: string) => void = () => {};
  private program!: WebGLProgram;
  private uniforms!: UniformMap;
  private vao: WebGLVertexArrayObject | null = null;
  private quadVbo: WebGLBuffer | null = null;
  private instVbo: WebGLBuffer | null = null;
  private count = 0;
  private loaded = false;
  private loading = false;
  private error: string | null = null;
  private bbox: [number, number, number, number] | null = null;
  private loadPromise: Promise<void> | null = null;

  init(gl: WebGL2RenderingContext, domain: VegetationDomain, notify: (message: string) => void): void {
    this.gl = gl;
    this.domain = domain;
    this.notify = notify;
    this.program = createProgram(gl, VERTEX, FRAGMENT, 'vegetation');
    this.uniforms = getUniforms(gl, this.program, ['uHeight', 'uViewProj', 'uDomainKm', 'uExag', 'uHeightScale', 'uDensity', 'uCameraPos', 'uFogColor', 'uFogDensity', 'uOpacity', 'uSunDir']);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const quad = new Float32Array([-0.5, 0, 0.5, 0, 0.5, 1, -0.5, 0, 0.5, 1, -0.5, 1]);
    this.quadVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    this.instVbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(8 * 8), gl.DYNAMIC_DRAW);
    const stride = 32; // 8 floats : pos(2), size(2), seed/rank(2), species/conf(2)
    for (const [loc, size, off] of [[1, 2, 0], [2, 2, 8], [3, 2, 16], [4, 2, 24]] as const) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, off);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);
  }

  load(url: string): Promise<void> {
    if (this.loadPromise) return this.loadPromise;
    this.loading = true;
    this.loadPromise = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as VegetationData;
        const trees = Array.isArray(data.trees) ? data.trees : [];
        const gl = this.gl;
        const { west, south, east, north } = this.domain;
        const kLon = this.domain.widthKm / (east - west);
        const kLat = this.domain.heightKm / (north - south);
        const arr = new Float32Array(trees.length * 8);
        let n = 0;
        for (let i = 0; i < trees.length; i++) {
          const t = trees[i];
          const x = (t.lon - west) * kLon, y = (t.lat - south) * kLat;
          if (!(x > 0 && x < this.domain.widthKm && y > 0 && y < this.domain.heightKm)) continue;
          const o = n * 8;
          const seed = (Math.abs(Math.sin((t.lon * 12.9898 + t.lat * 78.233) * 43758.5453)) % 1);
          const rank = typeof t.rank === 'number' ? t.rank : ((i * 0.61803398875) % 1);
          arr[o] = x; arr[o + 1] = y;
          arr[o + 2] = t.heightM / 1000; arr[o + 3] = t.radiusM / 1000;
          arr[o + 4] = seed; arr[o + 5] = rank;
          arr[o + 6] = t.species === 'conifer' ? 1 : 0; arr[o + 7] = t.conf ?? 0.5;
          n++;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, this.instVbo);
        gl.bufferData(gl.ARRAY_BUFFER, arr.subarray(0, n * 8), gl.STATIC_DRAW);
        this.count = n;
        if (data.bboxWgs84) this.bbox = [data.bboxWgs84.west, data.bboxWgs84.south, data.bboxWgs84.east, data.bboxWgs84.north];
        this.loaded = n > 0;
        this.error = null;
      } catch (err) {
        this.error = (err as Error)?.message || String(err);
        if (!/HTTP 404/.test(this.error)) this.notify(`Végétation 3D indisponible : ${this.error}`);
      } finally {
        this.loading = false;
      }
    })();
    return this.loadPromise;
  }

  get drawable(): boolean { return Boolean(this.gl && this.loaded && this.count > 0); }

  draw(pose: CameraPose, state: AppState, env: RenderEnv, opacity = 1): void {
    if (!this.drawable || !state.vegetation3d) return;
    const layerAlpha = Math.max(0, Math.min(1, opacity));
    if (layerAlpha <= 0.001) return;
    // À vue régionale, les arbres seraient sub-pixel : on ne les dessine qu'à distance rapprochée.
    if (pose.distance > 32) return;
    const density = Math.max(0, Math.min(1, Number(state.treeDensity ?? 0.85)));
    if (density <= 0.001) return;
    const heightScale = Math.max(0.3, Math.min(2.5, Number(state.treeHeightScale ?? 1)));
    const gl = this.gl, u = this.uniforms;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, env.heightTex);
    gl.uniform1i(u.uHeight, 0);
    gl.uniformMatrix4fv(u.uViewProj, false, pose.viewProj as Float32Array);
    gl.uniform2f(u.uDomainKm, this.domain.widthKm, this.domain.heightKm);
    gl.uniform1f(u.uExag, state.exaggeration);
    gl.uniform1f(u.uHeightScale, heightScale);
    gl.uniform1f(u.uDensity, density);
    gl.uniform3f(u.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
    gl.uniform3f(u.uFogColor, env.fogColor[0], env.fogColor[1], env.fogColor[2]);
    gl.uniform1f(u.uFogDensity, env.fogDensity);
    gl.uniform1f(u.uOpacity, layerAlpha);
    gl.uniform3f(u.uSunDir, env.sun[0], env.sun[1], env.sun[2]);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  status(): VegetationStatus {
    return { loaded: this.loaded, loading: this.loading, error: this.error, count: this.count, bbox: this.bbox };
  }
}
