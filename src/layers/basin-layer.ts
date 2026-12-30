import { createProgram, getUniforms, type UniformMap } from '../engine/gl';
import { TERRAIN_OCCLUSION_FRAGMENT } from './terrain-occlusion';
import type { CameraPose } from '../core/camera';
import type { AppState, BasinLabelsMeta, RawHmpk } from '../types';
import { fetchHmpk, fetchJson } from '../sources/dataset';
import { hmpkSection } from '../sources/hmpk';
import type { RenderEnv } from './vector-layer';

// Les remplissages de bassins sont peints par le shader du terrain (texture basin-colors.png) ;
// cette couche ne dessine que les contours, densifiés pour épouser le relief.

const OUTLINE_VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec2 aUv;
layout(location=1) in vec2 aOff;
layout(location=2) in float aArc;
layout(location=3) in vec4 aColor;
uniform sampler2D uHeight;
uniform mat4 uViewProj;
uniform vec2 uDomainKm;
uniform float uExag;
uniform float uWidthScale;
uniform float uHeightLod;
uniform float uLiftKm;
out vec4 vColor;
out vec3 vWorld;
void main() {
  vec2 xy = aUv * uDomainKm + aOff * uWidthScale;
  vec2 uv = clamp(xy / uDomainKm, 0.0, 1.0);
  float h = textureLod(uHeight, uv, uHeightLod).r;
  vWorld = vec3(xy, h * 0.001 * uExag + uLiftKm);
  vColor = aColor;
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

const OUTLINE_FRAGMENT = `#version 300 es
precision highp float;
in vec4 vColor;
in vec3 vWorld;
uniform float uAlpha;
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
  vec3 col = mix(vColor.rgb, uFogColor, fog * 0.55);
  outColor = vec4(col, uAlpha);
}`;

export class BasinLayer {
  private gl!: WebGL2RenderingContext;
  private outlineProgram!: WebGLProgram;
  private outlineU!: UniformMap;
  private outlineVao: WebGLVertexArrayObject | null = null;
  private outlineCount = 0;
  private widthKm = 1;
  private heightKm = 1;
  private buffers: WebGLBuffer[] = [];
  labelsMeta: BasinLabelsMeta | null = null;
  loaded = false;
  basinCount = 0;
  labelCount = 0;

  init(gl: WebGL2RenderingContext, widthKm: number, heightKm: number): void {
    this.gl = gl;
    this.widthKm = widthKm;
    this.heightKm = heightKm;
    this.outlineProgram = createProgram(gl, OUTLINE_VERTEX, OUTLINE_FRAGMENT, 'basins-outline');
    this.outlineU = getUniforms(gl, this.outlineProgram, ['uHeight', 'uViewProj', 'uDomainKm', 'uExag', 'uWidthScale', 'uHeightLod', 'uLiftKm', 'uAlpha', 'uCameraPos', 'uFogColor', 'uFogDensity']);
  }

  async load(url: string, metaUrl: string, onProgress?: (loaded: number, total: number | null) => void): Promise<void> {
    const gl = this.gl;
    const [{ raw, meta }, labels] = await Promise.all([fetchHmpk<any>(url, onProgress), fetchJson<BasinLabelsMeta>(metaUrl)]);
    const outlineVerts = hmpkSection<Float32Array>(raw, 'outlineVertices');
    const outlineColors = hmpkSection<Uint8Array>(raw, 'outlineColors');
    const outlineVao = gl.createVertexArray()!;
    gl.bindVertexArray(outlineVao);
    const ovBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, ovBuf);
    gl.bufferData(gl.ARRAY_BUFFER, outlineVerts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 20, 16);
    const ocBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, ocBuf);
    gl.bufferData(gl.ARRAY_BUFFER, outlineColors, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, 4, 0);
    this.buffers.push(ovBuf, ocBuf);
    gl.bindVertexArray(null);
    this.outlineVao = outlineVao;
    this.outlineCount = outlineVerts.length / 5;
    this.labelsMeta = labels;
    this.loaded = true;
    this.basinCount = meta.basinCount;
    this.labelCount = meta.labelCount as number;
    raw.buffer = new ArrayBuffer(0);
  }

  private liftKm(pose: CameraPose): number {
    return Math.min(0.03, Math.max(0.0006, pose.distance * 0.000004));
  }

  drawOutline(pose: CameraPose, state: AppState, env: RenderEnv, opacity = 1): void {
    if (!this.loaded || !this.outlineVao || !state.basins || state.basinOpacity <= 0.001 || opacity <= 0.001) return;
    const gl = this.gl, u = this.outlineU;
    const lift = this.liftKm(pose);
    const widthScale = Math.min(16, Math.max(0.3, pose.distance / 78));
    gl.useProgram(this.outlineProgram);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(this.outlineVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, env.heightTex);
    gl.uniform1i(u.uHeight, 0);
    gl.uniformMatrix4fv(u.uViewProj, false, pose.viewProj);
    gl.uniform2f(u.uDomainKm, this.widthKm, this.heightKm);
    gl.uniform1f(u.uExag, state.exaggeration);
    gl.uniform1f(u.uWidthScale, widthScale);
    gl.uniform1f(u.uHeightLod, pose.distance > 900 ? 1 : 0);
    gl.uniform1f(u.uLiftKm, lift * 0.6);
    gl.uniform1f(u.uAlpha, Math.min(0.92, state.basinOpacity * 1.9 + 0.14) * Math.max(0, Math.min(1, opacity)));
    gl.uniform3f(u.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
    gl.uniform3f(u.uFogColor, env.fogColor[0], env.fogColor[1], env.fogColor[2]);
    gl.uniform1f(u.uFogDensity, env.fogDensity);
    gl.drawArrays(gl.TRIANGLES, 0, this.outlineCount);
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  dispose(): void {
    const gl = this.gl;
    if (gl) {
      if (this.outlineVao) gl.deleteVertexArray(this.outlineVao);
      for (const b of this.buffers) gl.deleteBuffer(b);
      gl.deleteProgram(this.outlineProgram);
    }
    this.buffers = [];
  }
}
