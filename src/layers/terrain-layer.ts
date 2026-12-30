import { createProgram, createTexture2DFromData, createTexture2DFromImage, getUniforms, type UniformMap } from '../engine/gl';
import { sphereInFrustum, type Vec3 } from '../core/math';
import type { CameraPose } from '../core/camera';
import type { AppState, Manifest } from '../types';
import { effectiveLayerOpacity } from '../core/layers';
import type { OverlayBinding } from './overlay-layer';

const GRID = 48;
const MAX_DEPTH = 8;
const MAX_PATCHES = 4096;
const SPLIT_PX = 240;
const EPS = 1e-9;

const VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec2 aLocal;
layout(location=1) in float aSkirt;
layout(location=2) in vec4 iUv;
layout(location=3) in vec2 iLodDrop;
uniform sampler2D uHeight;
uniform mat4 uViewProj;
uniform vec2 uDomainKm;
uniform float uExag;
out vec2 vUv;
out vec3 vWorld;
out float vHeightM;
void main() {
  vUv = iUv.xy + aLocal * iUv.zw;
  float h = textureLod(uHeight, vUv, iLodDrop.x).r;
  float z = h * 0.001 * uExag;
  if (aSkirt > 0.5) z -= iLodDrop.y * 0.001 * uExag;
  vec2 xy = vUv * uDomainKm;
  vWorld = vec3(xy, z);
  vHeightM = h;
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv;
in vec3 vWorld;
in float vHeightM;
uniform sampler2D uHeight;
uniform sampler2D uNormal;
uniform sampler2D uImagery;
uniform sampler2D uBasin;
uniform float uBasinAlpha;
uniform sampler2D uWaterMask;
uniform float uWaterEnabled;
uniform float uTime;
uniform sampler2D uOverlay0;
uniform sampler2D uOverlay1;
uniform sampler2D uOverlay2;
uniform vec4 uOverlayRect0;
uniform vec4 uOverlayRect1;
uniform vec4 uOverlayRect2;
uniform float uOverlayAlpha0;
uniform float uOverlayAlpha1;
uniform float uOverlayAlpha2;
uniform sampler2D uHdImagery;
uniform vec4 uHdRect;
uniform float uHdAlpha;
uniform vec2 uHdMerc;
uniform vec2 uHdTexel;
uniform float uMaster;
uniform float uMasterSharp;
uniform float uMasterContrast;
uniform float uMasterSat;
uniform sampler2D uHrdemNormal;
uniform vec4 uHrdemRect;
uniform float uHrdemOn;
uniform vec2 uLatRange;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec2 uDomainKm;
uniform float uExag;
uniform float uUseImagery;
uniform float uUseHypso;
uniform float uContours;
uniform float uContourStrength;
out vec4 outColor;

vec3 masterEnhance(vec3 c, float contrast, float sat) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, sat);
  return clamp((c - 0.5) * (1.0 + contrast * 1.8) + 0.5, 0.0, 1.0);
}

vec3 hypo(float h) {
  vec3 c = mix(vec3(0.10, 0.26, 0.31), vec3(0.22, 0.41, 0.29), smoothstep(-60.0, 10.0, h));
  c = mix(c, vec3(0.35, 0.52, 0.33), smoothstep(10.0, 160.0, h));
  c = mix(c, vec3(0.57, 0.62, 0.38), smoothstep(160.0, 380.0, h));
  c = mix(c, vec3(0.76, 0.66, 0.43), smoothstep(380.0, 580.0, h));
  c = mix(c, vec3(0.72, 0.53, 0.37), smoothstep(580.0, 800.0, h));
  c = mix(c, vec3(0.59, 0.46, 0.41), smoothstep(800.0, 1050.0, h));
  c = mix(c, vec3(0.72, 0.66, 0.63), smoothstep(1050.0, 1350.0, h));
  c = mix(c, vec3(0.90, 0.88, 0.85), smoothstep(1350.0, 1700.0, h));
  c = mix(c, vec3(1.0, 1.0, 1.0), smoothstep(1700.0, 2000.0, h));
  return c;
}

void main() {
  vec2 nr = texture(uNormal, vUv).rg * 2.0 - 1.0;
  float nz = sqrt(max(0.035, 1.0 - dot(nr, nr)));
  float nExag = min(uExag, 10.0);
  vec3 n = normalize(vec3(nr.x * nExag, nr.y * nExag, nz));
  if (uHrdemOn > 0.5) {
    vec2 huv = (vUv - uHrdemRect.xy) / uHrdemRect.zw;
    if (huv.x >= 0.0 && huv.x <= 1.0 && huv.y >= 0.0 && huv.y <= 1.0) {
      vec3 hr = texture(uHrdemNormal, huv).rgb * 2.0 - 1.0;
      n = normalize(vec3(hr.x * nExag * 1.35, hr.y * nExag * 1.35, max(0.08, hr.z)));
    }
  }

  float hf = texture(uHeight, vUv).r;
  vec3 img = texture(uImagery, vUv).rgb;
  img = clamp((img - 0.5) * 1.1 + 0.5, 0.0, 1.0);
  if (uMaster > 0.5) img = masterEnhance(img, uMasterContrast, uMasterSat);
  vec3 hyp = hypo(vHeightM);
  vec3 base;
  if (uUseImagery > 0.5 && uUseHypso > 0.5) base = mix(img, hyp, 0.44);
  else if (uUseImagery > 0.5) base = img;
  else if (uUseHypso > 0.5) base = hyp;
  else base = mix(img, vec3(0.42, 0.46, 0.39), 0.6);

  // Bassins versants : teinte peinte sur le terrain (aucune géométrie supplémentaire, aucun conflit de profondeur).
  if (uBasinAlpha > 0.001) {
    vec4 bt = texture(uBasin, vUv);
    base = mix(base, bt.rgb, clamp(uBasinAlpha * bt.a, 0.0, 0.88));
  }

  // Relief : lumière directionnelle souple + occlusion de vallée à basse fréquence.
  float ndl = max(dot(n, uSunDir), 0.0);
  float wrap = clamp((dot(n, uSunDir) + 0.28) / 1.28, 0.0, 1.0);
  float diff = mix(wrap, ndl, 0.35);
  float cav = clamp((textureLod(uHeight, vUv, 5.0).r - hf) / 480.0, -0.2, 0.16);

  // Ombres portées par le relief (marche d'horizon vers le soleil) : une montagne qui masque
  // le terrain derrière projette une ombre, ce qui rend l'occlusion et le relief lisible en 3D.
  float shadow = 0.0;
  float sunLen = length(uSunDir.xy);
  if (sunLen > 0.001 && uSunDir.z > 0.02) {
    vec2 rayDir = uSunDir.xy / sunLen;
    float tanElev = clamp(uSunDir.z / sunLen, 0.14, 2.4);
    for (int i = 0; i < 7; i++) {
      float offKm = 0.18 * pow(1.85, float(i));
      vec2 uvS = vUv + rayDir * (offKm / uDomainKm);
      if (uvS.x < 0.0 || uvS.x > 1.0 || uvS.y < 0.0 || uvS.y > 1.0) break;
      float hs = textureLod(uHeight, uvS, 0.0).r;
      float rayH = vHeightM + offKm * 1000.0 * tanElev;
      float excess = hs - rayH;
      if (excess > 0.0) shadow = max(shadow, smoothstep(0.0, 140.0, excess));
    }
  }
  // Contour d'occlusion : les pentes rasantes (crêtes/versants qui cachent l'arrière-plan) sont légèrement assombries.
  vec3 V = normalize(uCameraPos - vWorld);
  float grazing = pow(1.0 - clamp(abs(dot(n, V)), 0.0, 1.0), 3.0);
  float shade = (0.40 + (0.68 + 0.5 * uSunDir.z) * diff + cav) * mix(1.0, 0.56, clamp(shadow, 0.0, 1.0)) * (1.0 - 0.16 * grazing);
  vec3 col = base * shade;

  // Reflet spéculaire discret sur les crêtes.
  vec3 H = normalize(V + uSunDir);
  float spec = pow(max(dot(n, H), 0.0), 36.0) * 0.07 * max(uSunDir.z, 0.0);
  col += vec3(1.0, 0.95, 0.86) * spec;

  // Courbes de niveau : 100 m (fines) et 500 m (maîtresses), anti-aliasées par dérivée.
  if (uContours > 0.5) {
    float hv = hf / 100.0;
    float fw = fwidth(hv);
    float dmin = abs(fract(hv - 0.5) - 0.5) / max(fw, 1e-5);
    float minor = (1.0 - smoothstep(0.0, 1.25, dmin)) * (1.0 - smoothstep(0.16, 0.55, fw));
    float hm = hf / 500.0;
    float fwm = fwidth(hm);
    float dmaj = abs(fract(hm - 0.5) - 0.5) / max(fwm, 1e-5);
    float major = (1.0 - smoothstep(0.0, 1.9, dmaj)) * (1.0 - smoothstep(0.3, 0.8, fwm));
    float a = max(minor * 0.30, major * 0.62) * uContourStrength;
    col = mix(col, vec3(0.06, 0.055, 0.045), a);
  }

  float dist = distance(vWorld, uCameraPos);

  // Eau : masque rasterisé (lacs, fleuve, rivières, océan) appliqué ici, sur le relief réel.
  // Aucune géométrie d'eau : les surfaces restent parfaitement planes et suivent le MNT.
  float wm = texture(uWaterMask, vUv).r * uWaterEnabled;
  float waterMix = smoothstep(0.32, 0.62, wm);
  if (waterMix > 0.001) {
    vec2 p = vWorld.xy;
    float t = uTime * 0.35;
    float rip = 1.0 - smoothstep(90.0, 720.0, dist);
    vec2 grad = vec2(
      cos(p.x * 0.42 + p.y * 0.18 + t) * 0.030 + cos(p.x * 0.9 - p.y * 0.55 + t * 1.3) * 0.014,
      cos(p.y * 0.5 - p.x * 0.15 - t * 0.8) * 0.030 + sin(p.x * 0.6 + p.y * 0.85 - t) * 0.014
    ) * (0.18 + 0.82 * rip);
    vec3 wn = normalize(vec3(-grad.x, -grad.y, 1.0));
    vec3 V = normalize(uCameraPos - vWorld);
    float fres = pow(1.0 - clamp(dot(wn, V), 0.0, 1.0), 3.0);
    vec3 waterCol = mix(vec3(0.035, 0.155, 0.265), vec3(0.09, 0.33, 0.50), 0.28 + 0.5 * fres);
    vec3 H = normalize(V + uSunDir);
    float spec = pow(max(dot(wn, H), 0.0), 64.0) * (0.22 + 0.35 * uSunDir.z) * (0.35 + 0.65 * rip);
    waterCol += vec3(1.0, 0.94, 0.82) * spec;
    col = mix(col, waterCol, waterMix);
  }

  // Imagerie haute résolution à la demande, puis couches optionnelles (Cadastre, GRHQ, LiDAR) : images drapées.
  // Fusion explicite dans l'ordre HD → Cadastre → GRHQ → LiDAR (les villes/rues restent des overlays 2D séparés).
  if (uHdAlpha > 0.001) {
    // La mosaïque HD est en tuiles Web Mercator : x linéaire en longitude, y converti depuis la latitude.
    // Calcul local (différences de vUv) pour éviter l'annulation catastrophique de float32 qui
    // quantifiait fortement la texture aux zooms extrêmes (z18–z20).
    float spanDeg = uLatRange.y - uLatRange.x;
    float latS = uLatRange.x + uHdRect.y * spanDeg;
    float dLat = (vUv.y - uHdRect.y) * spanDeg;
    float totalLat = uHdRect.w * spanDeg;
    float latC = latS + 0.5 * totalLat;
    float latM = latS + 0.5 * dLat;
    float thX = (vUv.x - uHdRect.x) / uHdRect.z;
    float thY = (dLat / cos(radians(latM))) / (totalLat / cos(radians(latC)));
    if (thX >= 0.0 && thX <= 1.0 && thY >= 0.0 && thY <= 1.0) {
      vec2 th = vec2(thX, thY);
      vec4 hc = texture(uHdImagery, th);
      vec3 hcCol = hc.rgb;
      if (uMaster > 0.5) {
        if (uMasterSharp > 0.001) {
          vec2 tx = uHdTexel;
          vec3 blur = 0.25 * (
            texture(uHdImagery, clamp(th + vec2(tx.x, 0.0), 0.0, 1.0)).rgb +
            texture(uHdImagery, clamp(th - vec2(tx.x, 0.0), 0.0, 1.0)).rgb +
            texture(uHdImagery, clamp(th + vec2(0.0, tx.y), 0.0, 1.0)).rgb +
            texture(uHdImagery, clamp(th - vec2(0.0, tx.y), 0.0, 1.0)).rgb);
          hcCol = clamp(hcCol + (hcCol - blur) * (uMasterSharp * 1.8), 0.0, 1.0);
        }
        hcCol = masterEnhance(hcCol, uMasterContrast, uMasterSat);
      }
      col = mix(col, hcCol, clamp(hc.a * uHdAlpha, 0.0, 1.0));
    }
  }
  if (uOverlayAlpha0 > 0.001) {
    vec2 t0 = (vUv - uOverlayRect0.xy) / uOverlayRect0.zw;
    if (t0.x >= 0.0 && t0.x <= 1.0 && t0.y >= 0.0 && t0.y <= 1.0) {
      vec4 oc0 = texture(uOverlay0, t0);
      col = mix(col, oc0.rgb, clamp(oc0.a * uOverlayAlpha0, 0.0, 1.0));
    }
  }
  if (uOverlayAlpha1 > 0.001) {
    vec2 t1 = (vUv - uOverlayRect1.xy) / uOverlayRect1.zw;
    if (t1.x >= 0.0 && t1.x <= 1.0 && t1.y >= 0.0 && t1.y <= 1.0) {
      vec4 oc1 = texture(uOverlay1, t1);
      col = mix(col, oc1.rgb, clamp(oc1.a * uOverlayAlpha1, 0.0, 1.0));
    }
  }
  if (uOverlayAlpha2 > 0.001) {
    vec2 t2 = (vUv - uOverlayRect2.xy) / uOverlayRect2.zw;
    if (t2.x >= 0.0 && t2.x <= 1.0 && t2.y >= 0.0 && t2.y <= 1.0) {
      vec4 oc2 = texture(uOverlay2, t2);
      col = mix(col, oc2.rgb, clamp(oc2.a * uOverlayAlpha2, 0.0, 1.0));
    }
  }

  // Brume atmosphérique.
  float fog = 1.0 - exp(-dist * uFogDensity);
  col = mix(col, uFogColor, clamp(fog, 0.0, 0.82));
  outColor = vec4(col, 1.0);
}`;

interface PatchInstance { u0: number; v0: number; du: number; dv: number; lod: number; drop: number }

export class TerrainLayer {
  private gl!: WebGL2RenderingContext;
  private manifest!: Manifest;
  private program!: WebGLProgram;
  private uniforms!: UniformMap;
  private vao!: WebGLVertexArrayObject;
  private indexCount = 0;
  private instanceBuffer!: WebGLBuffer;
  private instanceData = new Float32Array(MAX_PATCHES * 6);
  private instanceCount = 0;
  private heightTex!: WebGLTexture;
  private normalTex!: WebGLTexture;
  private imageryTextures = new Map<string, WebGLTexture>();
  private activeImageryId: string | null = null;
  private basinTex: WebGLTexture | null = null;
  private waterMaskTex: WebGLTexture | null = null;
  private hrdemNormalTex: WebGLTexture | null = null;
  private hrdemRect: [number, number, number, number] = [0, 0, 1, 1];
  private widthKm = 1;
  private heightKm = 1;
  private latSouth = 43.5;
  private latNorth = 51;
  private maxElevationKm = 3;
  renderTriangles = 0;
  patchCount = 0;
  private scratch: PatchInstance = { u0: 0, v0: 0, du: 1, dv: 1, lod: 0, drop: 0 };
  get heightTexture(): WebGLTexture { return this.heightTex; }
  get basinTexture(): WebGLTexture | null { return this.basinTex; }
  get initialized(): boolean { return Boolean(this.gl && this.program); }
  get currentImageryId(): string | null { return this.activeImageryId; }
  hasImagery(id: string): boolean { return this.imageryTextures.has(id); }

  init(gl: WebGL2RenderingContext, manifest: Manifest, heightBuffer: ArrayBuffer, normalBuffer: ArrayBuffer, imagery: { id: string; image: TexImageSource } | null, basinImage: TexImageSource | null = null, waterMaskImage: TexImageSource | null = null): void {
    this.gl = gl;
    this.manifest = manifest;
    this.widthKm = manifest.projection.widthKm;
    this.heightKm = manifest.projection.heightKm;
    this.latSouth = manifest.region.bbox.south;
    this.latNorth = manifest.region.bbox.north;
    this.maxElevationKm = manifest.dem.maxMeters / 1000;
    const W = manifest.dem.width, H = manifest.dem.height;

    this.program = createProgram(gl, VERTEX, FRAGMENT, 'terrain');
    this.uniforms = getUniforms(gl, this.program, [
      'uHeight', 'uNormal', 'uImagery', 'uViewProj', 'uDomainKm', 'uExag', 'uCameraPos', 'uSunDir',
      'uFogColor', 'uFogDensity', 'uUseImagery', 'uUseHypso', 'uContours', 'uContourStrength', 'uBasin', 'uBasinAlpha',
      'uWaterMask', 'uWaterEnabled', 'uTime',
      'uOverlay0', 'uOverlay1', 'uOverlay2', 'uOverlayRect0', 'uOverlayRect1', 'uOverlayRect2', 'uOverlayAlpha0', 'uOverlayAlpha1', 'uOverlayAlpha2',
      'uHdImagery', 'uHdRect', 'uHdAlpha', 'uHdMerc', 'uLatRange', 'uHdTexel', 'uMaster', 'uMasterSharp', 'uMasterContrast', 'uMasterSat', 'uHrdemNormal', 'uHrdemRect', 'uHrdemOn',
    ]);

    const half = new Uint16Array(heightBuffer);
    this.heightTex = createTexture2DFromData(gl, W, H, gl.R16F, gl.RED, gl.HALF_FLOAT, half, { mipmaps: true, filter: gl.LINEAR });
    const normal = new Uint8Array(normalBuffer);
    this.normalTex = createTexture2DFromData(gl, W, H, gl.RG8, gl.RG, gl.UNSIGNED_BYTE, normal, { mipmaps: true, filter: gl.LINEAR });
    if (imagery) { const tex = createTexture2DFromImage(gl, imagery.image, { mipmaps: true, srgb: false }); this.imageryTextures.set(imagery.id, tex); this.activeImageryId = imagery.id; }
    if (basinImage) this.basinTex = createTexture2DFromImage(gl, basinImage, { mipmaps: true, srgb: false });
    if (waterMaskImage) this.waterMaskTex = createTexture2DFromImage(gl, waterMaskImage, { mipmaps: true, srgb: false });
    // Si l'extension de rendu flottant n'est pas là, generateMipmap(R16F) peut échouer : on le signale.
    const err = gl.getError();
    if (err !== gl.NO_ERROR) console.warn(`[terrain] erreur GL après upload des textures : 0x${err.toString(16)}`);

    this.buildTemplate();
  }

  /** Ajoute la normale HRDEM 1 m locale (nDSM/DTM LiDAR) pour le relief fin dans sa zone. */
  setHrdem(meta: { bboxWgs84: { west: number; south: number; east: number; north: number } }, image: TexImageSource, domain: { west: number; south: number; east: number; north: number }): void {
    if (!this.gl) return;
    const b = meta.bboxWgs84;
    const rect: [number, number, number, number] = [
      (b.west - domain.west) / (domain.east - domain.west),
      (b.south - domain.south) / (domain.north - domain.south),
      (b.east - b.west) / (domain.east - domain.west),
      (b.north - b.south) / (domain.north - domain.south),
    ];
    if (this.hrdemNormalTex) this.gl.deleteTexture(this.hrdemNormalTex);
    this.hrdemNormalTex = createTexture2DFromImage(this.gl, image, { mipmaps: true, srgb: false });
    this.hrdemRect = rect;
  }

  /** Ajoute (ou remplace) la texture d'une source d'imagerie sans bloquer le rendu courant. */
  addImagery(id: string, image: TexImageSource): void {
    if (!this.gl) return;
    const old = this.imageryTextures.get(id);
    const tex = createTexture2DFromImage(this.gl, image, { mipmaps: true, srgb: false });
    this.imageryTextures.set(id, tex);
    if (old) this.gl.deleteTexture(old);
    if (!this.activeImageryId) this.activeImageryId = id;
  }

  setActiveImagery(id: string): boolean {
    if (!this.imageryTextures.has(id)) return false;
    this.activeImageryId = id;
    return true;
  }

  private buildTemplate(): void {
    const gl = this.gl, G = GRID;
    const verts: number[] = [];
    const idx: number[] = [];
    const gridIndex = (i: number, j: number) => j * (G + 1) + i;
    for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) verts.push(i / G, j / G, 0);
    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
      const a = gridIndex(i, j), b = gridIndex(i + 1, j), c = gridIndex(i, j + 1), d = gridIndex(i + 1, j + 1);
      idx.push(a, b, c, b, d, c);
    }
    let next = (G + 1) * (G + 1);
    const addSkirt = (edgeIndex: (k: number) => [number, number], reversed = false) => {
      const base = next;
      for (let k = 0; k <= G; k++) {
        const [i, j] = edgeIndex(k);
        verts.push(i / G, j / G, 1);
        next++;
      }
      for (let k = 0; k < G; k++) {
        const t0 = k, t1 = k + 1;
        const e0 = edgeIndex(t0), e1 = edgeIndex(t1);
        const topA = gridIndex(e0[0], e0[1]), topB = gridIndex(e1[0], e1[1]);
        const botA = base + t0, botB = base + t1;
        if (reversed) idx.push(topA, topB, botA, topB, botB, botA);
        else idx.push(topA, botA, topB, topB, botA, botB);
      }
    };
    addSkirt((k) => [k, 0]);
    addSkirt((k) => [k, G], true);
    addSkirt((k) => [0, k], true);
    addSkirt((k) => [G, k]);

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 12, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 12, 8);
    const ibo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    this.indexCount = idx.length;

    this.instanceBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, this.instanceData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 24, 0);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 24, 16);
    gl.vertexAttribDivisor(3, 1);
    gl.bindVertexArray(null);
  }

  update(pose: CameraPose, exaggeration: number): void {
    const W = this.widthKm, H = this.heightKm;
    const maxZ = this.maxElevationKm * exaggeration;
    const focal = pose.focalPx;
    const cam = pose.position;
    const data = this.instanceData;
    let count = 0;
    const halfDiagRoot = 0.5 * Math.hypot(W, H);

    const visit = (u0: number, v0: number, du: number, depth: number) => {
      const cu = u0 + du * 0.5, cv = v0 + du * 0.5;
      const cx = cu * W, cy = cv * H;
      const halfDiag = halfDiagRoot * du;
      const radius = Math.hypot(halfDiag, maxZ * 0.5);
      if (!sphereInFrustum(pose.frustum, cx, cy, maxZ * 0.5, radius)) return;
      const dx = cx - cam[0], dy = cy - cam[1];
      const dist = Math.max(0.01, Math.hypot(dx, dy));
      const sizeKm = du * W;
      const projected = (sizeKm * focal) / dist;
      if (projected > SPLIT_PX && depth < MAX_DEPTH && count + 64 < MAX_PATCHES) {
        const nd = du * 0.5, ndp = depth + 1;
        visit(u0, v0, nd, ndp);
        visit(u0 + nd, v0, nd, ndp);
        visit(u0, v0 + nd, nd, ndp);
        visit(u0 + nd, v0 + nd, nd, ndp);
        return;
      }
      if (count >= MAX_PATCHES) return;
      const lod = Math.max(0, Math.min(3.5, Math.log2(Math.max((du * W) / (GRID * 6), (du * H) / (GRID * 6), 1))));
      const drop = 35 + 0.0012 * du * W * 1000;
      const o = count * 6;
      data[o] = u0; data[o + 1] = v0; data[o + 2] = du; data[o + 3] = du; data[o + 4] = lod; data[o + 5] = drop;
      count++;
    };
    visit(0, 0, 1, 0);
    this.instanceCount = count;
    this.patchCount = count;
    this.renderTriangles = count * GRID * GRID * 2 + count * GRID * 4 * 2;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * 6);
  }

  draw(pose: CameraPose, state: AppState, sun: Vec3, fogColor: Vec3, fogDensity: number, time = 0, overlays: OverlayBinding[] = [], hd: { active: boolean; texture: WebGLTexture | null; rect: [number, number, number, number]; mercSouth: number; mercNorth: number; texelX?: number; texelY?: number } | null = null): void {
    if (this.instanceCount === 0) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.heightTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.normalTex);
    const imageryTex = this.activeImageryId ? this.imageryTextures.get(this.activeImageryId) ?? null : null;
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, imageryTex ?? this.normalTex);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.basinTex ?? this.normalTex);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, this.waterMaskTex ?? this.normalTex);
    const u = this.uniforms;
    gl.uniform1i(u.uHeight, 0);
    gl.uniform1i(u.uNormal, 1);
    gl.uniform1i(u.uImagery, 2);
    gl.uniform1i(u.uBasin, 3);
    gl.uniform1i(u.uWaterMask, 4);
    gl.uniform1f(u.uBasinAlpha, state.basins && this.basinTex ? state.basinOpacity : 0);
    gl.uniform1f(u.uWaterEnabled, state.water && this.waterMaskTex ? 1 : 0);
    gl.uniform1f(u.uTime, time);
    for (let i = 0; i < 3; i++) {
      const b = overlays[i];
      gl.activeTexture(gl.TEXTURE5 + i);
      gl.bindTexture(gl.TEXTURE_2D, b?.active && b.texture ? b.texture : this.normalTex);
      gl.uniform1i(u[`uOverlay${i}`], 5 + i);
      if (b?.active && b.texture) {
        gl.uniform4f(u[`uOverlayRect${i}`], b.rect[0], b.rect[1], b.rect[2], b.rect[3]);
        gl.uniform1f(u[`uOverlayAlpha${i}`], Math.max(0, Math.min(1, b.opacity)));
      } else {
        gl.uniform4f(u[`uOverlayRect${i}`], 0, 0, 1, 1);
        gl.uniform1f(u[`uOverlayAlpha${i}`], 0);
      }
    }
    gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_2D, hd?.active && hd.texture ? hd.texture : this.normalTex);
    gl.uniform1i(u.uHdImagery, 8);
    gl.uniform2f(u.uLatRange, this.latSouth, this.latNorth);
    if (hd?.active && hd.texture) {
      gl.uniform4f(u.uHdRect, hd.rect[0], hd.rect[1], hd.rect[2], hd.rect[3]);
      gl.uniform2f(u.uHdMerc, hd.mercSouth, hd.mercNorth);
      gl.uniform2f(u.uHdTexel, hd.texelX ?? 0, hd.texelY ?? 0);
      gl.uniform1f(u.uHdAlpha, effectiveLayerOpacity(state, 'hd'));
    } else {
      gl.uniform4f(u.uHdRect, 0, 0, 1, 1);
      gl.uniform2f(u.uHdMerc, 0, 1);
      gl.uniform2f(u.uHdTexel, 0, 0);
      gl.uniform1f(u.uHdAlpha, 0);
    }
    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_2D, this.hrdemNormalTex ?? this.normalTex);
    gl.uniform1i(u.uHrdemNormal, 9);
    gl.uniform4f(u.uHrdemRect, this.hrdemRect[0], this.hrdemRect[1], this.hrdemRect[2], this.hrdemRect[3]);
    gl.uniform1f(u.uHrdemOn, state.hrdemRelief !== false && this.hrdemNormalTex ? 1 : 0);
    const isMaster = state.imagerySource === 'hypermap' && Boolean(state.imagery);
    gl.uniform1f(u.uMaster, isMaster ? 1 : 0);
    gl.uniform1f(u.uMasterSharp, Math.max(0, Math.min(1, Number(state.masterSharpness ?? 0.45))));
    gl.uniform1f(u.uMasterContrast, Math.max(0, Math.min(1, Number(state.masterContrast ?? 0.18))));
    gl.uniform1f(u.uMasterSat, Math.max(0.5, Math.min(1.5, Number(state.masterSaturation ?? 1.08))));
    gl.uniformMatrix4fv(u.uViewProj, false, pose.viewProj);
    gl.uniform2f(u.uDomainKm, this.widthKm, this.heightKm);
    gl.uniform1f(u.uExag, state.exaggeration);
    gl.uniform3f(u.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
    gl.uniform3f(u.uSunDir, sun[0], sun[1], sun[2]);
    gl.uniform3f(u.uFogColor, fogColor[0], fogColor[1], fogColor[2]);
    gl.uniform1f(u.uFogDensity, fogDensity);
    gl.uniform1f(u.uUseImagery, state.imagery && imageryTex ? 1 : 0);
    gl.uniform1f(u.uUseHypso, state.hypsometric ? 1 : 0);
    gl.uniform1f(u.uContours, state.contours ? 1 : 0);
    gl.uniform1f(u.uContourStrength, 0.92);
    gl.drawElementsInstanced(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0, this.instanceCount);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    const gl = this.gl;
    gl?.deleteProgram(this.program);
    gl?.deleteTexture(this.heightTex);
    gl?.deleteTexture(this.normalTex);
    if (gl) for (const tex of this.imageryTextures.values()) gl.deleteTexture(tex);
    this.imageryTextures.clear();
    this.activeImageryId = null;
    if (this.basinTex) gl?.deleteTexture(this.basinTex);
    if (this.waterMaskTex) gl?.deleteTexture(this.waterMaskTex);
    gl?.deleteVertexArray(this.vao);
    gl?.deleteBuffer(this.instanceBuffer);
  }
}
