// Réseaux régionaux statiques drapés sur le relief : chemins de fer et lignes électriques
// (packs data/vectors/railways.json et power-lines.json, issus d'OpenMapTiles/OSM/Overpass).
import { createProgram, getUniforms, hexToRgba, type UniformMap } from '../engine/gl';
import { TERRAIN_OCCLUSION_FRAGMENT } from './terrain-occlusion';
import type { CameraPose } from '../core/camera';
import type { AppState } from '../types';
import type { RenderEnv } from './vector-layer';

export interface NetworksDomain { west: number; south: number; east: number; north: number; widthKm: number; heightKm: number }
export interface NetworksStatus { loaded: boolean; error: string | null; railLines: number; powerLines: number; powerMinorLines: number; bridgeLines: number; railVertices: number; powerVertices: number; bridgeVertices: number }

const VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
layout(location=0) in vec2 aUv;
layout(location=1) in vec2 aOff;
uniform sampler2D uHeight;
uniform mat4 uViewProj;
uniform vec2 uDomainKm;
uniform float uExag;
uniform float uWidthScale;
uniform float uLiftKm;
out vec3 vWorld;
void main() {
  vec2 xy = aUv * uDomainKm + aOff * uWidthScale;
  vec2 uv = clamp(xy / uDomainKm, 0.0, 1.0);
  float h = textureLod(uHeight, uv, 0.0).r;
  vWorld = vec3(xy, h * 0.001 * uExag + uLiftKm);
  gl_Position = uViewProj * vec4(vWorld, 1.0);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vWorld;
uniform vec4 uColor;
uniform vec3 uCameraPos;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform sampler2D uHeight;
uniform vec2 uDomainKm;
uniform float uExag;
out vec4 outColor;
${TERRAIN_OCCLUSION_FRAGMENT}
void main() {
  if (terrainOccluded(vWorld) > 0.5) discard;
  float dist = distance(vWorld, uCameraPos);
  float fog = clamp(1.0 - exp(-dist * uFogDensity), 0.0, 0.7);
  outColor = vec4(mix(uColor.rgb, uFogColor, fog * 0.55), uColor.a);
}`;

interface Range { network: 'railCasing' | 'railFill' | 'powerMajor' | 'bridgeRoad' | 'bridgeRail'; color: [number, number, number, number]; widthKm: number; start: number; count: number }
interface MinorCell { bbox: [number, number, number, number]; start: number; count: number }

function pushRibbon(out: number[], flat: number[], widthKm: number, domain: NetworksDomain, startIndex: number): void {
  const half = widthKm / 2, cap = half * 0.65;
  const n = flat.length / 2;
  for (let i = 0; i + 1 < n; i++) {
    const x0 = (flat[i * 2] - domain.west) * ((domain.widthKm) / (domain.east - domain.west));
    const y0 = (flat[i * 2 + 1] - domain.south) * ((domain.heightKm) / (domain.north - domain.south));
    const x1 = (flat[i * 2 + 2] - domain.west) * ((domain.widthKm) / (domain.east - domain.west));
    const y1 = (flat[i * 2 + 3] - domain.south) * ((domain.heightKm) / (domain.north - domain.south));
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
    if (len < 1e-7) continue;
    const ux = dx / len, uy = dy / len, nx = -uy * half, ny = ux * half, ex = ux * cap, ey = uy * cap;
    const ax = x0 - ex, ay = y0 - ey, bx = x1 + ex, by = y1 + ey;
    const axu = ax / domain.widthKm, ayv = ay / domain.heightKm, bxu = bx / domain.widthKm, byv = by / domain.heightKm;
    out.push(axu, ayv, nx, ny, axu, ayv, -nx, -ny, bxu, byv, nx, ny);
    out.push(axu, ayv, -nx, -ny, bxu, byv, -nx, -ny, bxu, byv, nx, ny);
  }
}

export class NetworksLayer {
  private gl!: WebGL2RenderingContext;
  private domain!: NetworksDomain;
  private notify: (message: string) => void = () => {};
  private program!: WebGLProgram;
  private uniforms!: UniformMap;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private ranges: Range[] = [];
  private minorCells: MinorCell[] = [];
  private ready = false;
  private loaded = false;
  private error: string | null = null;
  private railLines = 0;
  private powerLines = 0;
  private powerMinorLines = 0;
  private bridgeLines = 0;
  private railVertices = 0;
  private powerVertices = 0;
  private bridgeVertices = 0;
  private loadPromise: Promise<void> | null = null;

  init(gl: WebGL2RenderingContext, domain: NetworksDomain, notify: (message: string) => void): void {
    this.gl = gl;
    this.domain = domain;
    this.notify = notify;
    this.program = createProgram(gl, VERTEX, FRAGMENT, 'networks-ribbon');
    this.uniforms = getUniforms(gl, this.program, ['uHeight', 'uViewProj', 'uDomainKm', 'uExag', 'uWidthScale', 'uLiftKm', 'uColor', 'uCameraPos', 'uFogColor', 'uFogDensity']);
    this.ready = true;
  }

  /** Charge et construit les deux réseaux (JSON locaux, ~6 Mo). */
  load(urls: { railways?: string | null; powerLines?: string | null; bridges?: string | null }): Promise<void> {
    if (!this.ready) return Promise.resolve();
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      try {
        const [rail, power, bridges] = await Promise.all([
          urls.railways ? fetch(urls.railways).then((r) => r.ok ? r.json() : null).catch(() => null) : Promise.resolve(null),
          urls.powerLines ? fetch(urls.powerLines).then((r) => r.ok ? r.json() : null).catch(() => null) : Promise.resolve(null),
          urls.bridges ? fetch(urls.bridges).then((r) => r.ok ? r.json() : null).catch(() => null) : Promise.resolve(null),
        ]);
        if (!this.ready) return;
        this.build(rail, power, bridges);
        this.loaded = true;
        this.error = null;
      } catch (err) {
        this.error = (err as Error)?.message || String(err);
        this.notify(`Réseaux (rails/lignes électriques) indisponibles : ${this.error}`);
      }
    })();
    return this.loadPromise;
  }

  private build(rail: any, power: any, bridges: any = null): void {
    const d = this.domain;
    this.minorCells = [];
    const verts: number[] = [];
    const ranges: Range[] = [];
    const railLines: number[][] = Array.isArray(rail?.lines) ? rail.lines.map((l: any) => l.pts).filter((p: any) => Array.isArray(p) && p.length >= 4) : [];
    const powerMajor: number[][] = [];
    const powerMinor: number[][] = [];
    if (Array.isArray(power?.lines)) {
      for (const l of power.lines) {
        if (!Array.isArray(l?.pts) || l.pts.length < 4) continue;
        if (l.cls === 'minor_line') powerMinor.push(l.pts); else powerMajor.push(l.pts);
      }
    }
    // Le sérail : contour sombre + filet clair (lisible sur orthophoto et sur relief ombré).
    for (const pass of ['railCasing', 'railFill'] as const) {
      const start = verts.length / 4;
      const width = pass === 'railCasing' ? 0.05 : 0.022;
      for (const pts of railLines) pushRibbon(verts, pts, width, d, start);
      const count = verts.length / 4 - start;
      if (count > 0) ranges.push({ network: pass, color: pass === 'railCasing' ? hexToRgba('#2a1e13', 0.95) : hexToRgba('#ddd3bf', 0.95), widthKm: width, start, count });
    }
    if (ranges.length && ranges[0].network === 'railCasing') this.railVertices = ranges[0].count;
    this.railLines = railLines.length;

    // Lignes électriques : transport (yellow vif) puis distribution (jaune plus discret).
    const startMajor = verts.length / 4;
    for (const pts of powerMajor) pushRibbon(verts, pts, 0.032, d, startMajor);
    const countMajor = verts.length / 4 - startMajor;
    if (countMajor > 0) ranges.push({ network: 'powerMajor', color: hexToRgba('#ffd24a', 0.86), widthKm: 0.032, start: startMajor, count: countMajor });
    // Distribution locale : regroupée par cellule de 0,5° pour ne dessiner que les cellules visibles
    // (évite de traiter des dizaines de milliers de lignes hors champ à chaque image).
    const cells = new Map<string, { bbox: [number, number, number, number]; lines: number[][] }>();
    for (const pts of powerMinor) {
      let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
      let midLon = 0, midLat = 0; const n = pts.length / 2;
      for (let i = 0; i < n; i++) {
        const lon = pts[i * 2], lat = pts[i * 2 + 1];
        if (lon < minLon) minLon = lon; if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat; if (lat > maxLat) maxLat = lat;
        midLon += lon; midLat += lat;
      }
      midLon /= n; midLat /= n;
      const key = `${Math.floor(midLon / 0.5)}_${Math.floor(midLat / 0.5)}`;
      let cell = cells.get(key);
      if (!cell) { cell = { bbox: [minLon, minLat, maxLon, maxLat], lines: [] }; cells.set(key, cell); }
      else {
        cell.bbox[0] = Math.min(cell.bbox[0], minLon); cell.bbox[1] = Math.min(cell.bbox[1], minLat);
        cell.bbox[2] = Math.max(cell.bbox[2], maxLon); cell.bbox[3] = Math.max(cell.bbox[3], maxLat);
      }
      cell.lines.push(pts);
    }
    let countMinor = 0;
    for (const cell of cells.values()) {
      const start = verts.length / 4;
      for (const pts of cell.lines) pushRibbon(verts, pts, 0.017, d, start);
      const count = verts.length / 4 - start;
      if (count > 0) { this.minorCells.push({ bbox: cell.bbox, start, count }); countMinor += count; }
    }
    this.powerLines = powerMajor.length;
    this.powerMinorLines = powerMinor.length;
    this.powerVertices = countMajor + countMinor;
    // Ponts régionaux : tabliers routiers et ferroviaires surélevés (inventaire data/vectors/bridges.json).
    const ROAD_BRIDGE_STYLES: Record<string, { fill: string; casing: string; width: number }> = {
      motorway: { fill: '#ff9d3c', casing: '#2a1a0c', width: 0.062 },
      trunk: { fill: '#ffb75e', casing: '#2c1f10', width: 0.056 },
      primary: { fill: '#ffd078', casing: '#332715', width: 0.05 },
      secondary: { fill: '#ffe0a3', casing: '#3a301e', width: 0.044 },
      tertiary: { fill: '#f9e9c4', casing: '#3d3526', width: 0.038 },
      minor: { fill: '#f3eee2', casing: '#3f3a31', width: 0.032 },
      service: { fill: '#f3eee2', casing: '#3f3a31', width: 0.026 },
    };
    const bridgeData = Array.isArray(bridges?.bridges) ? bridges.bridges : [];
    const roadGroups = new Map<string, number[][]>();
    const railGroups = new Map<string, number[][]>();
    for (const b of bridgeData) {
      if (!Array.isArray(b?.pts) || b.pts.length < 4) continue;
      if (b.net === 'road') {
        const style = ROAD_BRIDGE_STYLES[b.style] ? b.style : 'minor';
        if (!roadGroups.has(style)) roadGroups.set(style, []);
        roadGroups.get(style)!.push(b.pts);
      } else if (b.net === 'rail') {
        const style = ['light_rail', 'tram', 'subway', 'monorail', 'funicular'].includes(b.style) ? b.style : 'rail';
        if (!railGroups.has(style)) railGroups.set(style, []);
        railGroups.get(style)!.push(b.pts);
      }
    }
    let bridgeLines = 0, bridgeVerts = 0;
    const firstBridgeVert = verts.length / 4;
    for (const [style, lines] of roadGroups) {
      const st = ROAD_BRIDGE_STYLES[style];
      for (const pass of ['casing', 'fill'] as const) {
        const width = pass === 'casing' ? st.width + 0.028 : st.width;
        const start = verts.length / 4;
        for (const pts of lines) pushRibbon(verts, pts, width, d, start);
        const count = verts.length / 4 - start;
        if (count > 0) ranges.push({ network: 'bridgeRoad', color: hexToRgba(pass === 'casing' ? st.casing : st.fill, 1), widthKm: width, start, count });
      }
      bridgeLines += lines.length;
    }
    for (const [style, lines] of railGroups) {
      const light = style !== 'rail';
      for (const pass of ['casing', 'fill'] as const) {
        const width = pass === 'casing' ? 0.058 : 0.026;
        const start = verts.length / 4;
        for (const pts of lines) pushRibbon(verts, pts, width, d, start);
        const count = verts.length / 4 - start;
        if (count > 0) ranges.push({ network: 'bridgeRail', color: hexToRgba(pass === 'casing' ? '#2d3540' : (light ? '#c7d2dc' : '#d8cfbf'), 1), widthKm: width, start, count });
      }
      bridgeLines += lines.length;
    }
    bridgeVerts = verts.length / 4 - firstBridgeVert;
    this.bridgeLines = bridgeLines;
    this.bridgeVertices = Math.max(0, bridgeVerts);
    this.ranges = ranges;
    this.minorCells = this.minorCells;

    const gl = this.gl;
    if (this.vao) { gl.deleteVertexArray(this.vao); this.vao = null; }
    if (this.vbo) { gl.deleteBuffer(this.vbo); this.vbo = null; }
    if (!verts.length) return;
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8); // 4 floats par sommet = 16 octets
    gl.bindVertexArray(null);
  }

  draw(pose: CameraPose, state: AppState, env: RenderEnv, opacity = 1): void {
    if (!this.loaded || !this.vao || !this.ranges.length) return;
    if (state.railways === false && state.powerLines === false) return;
    const layerAlpha = Math.max(0, Math.min(1, opacity));
    if (layerAlpha <= 0.001) return;
    const gl = this.gl, u = this.uniforms;
    const widthScale = Math.min(2.6, Math.max(0.01, pose.distance / 95, 0.62 * Math.min(1, pose.distance / 4)));
    // Soulèvement minimal pour rester plaqué au terrain (les tabliers de pont ont leur propre surélévation).
    const lift = Math.min(0.03, Math.max(0.0005, pose.distance * 0.000004));
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.CULL_FACE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, env.heightTex);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform1i(u.uHeight, 0);
    gl.uniformMatrix4fv(u.uViewProj, false, pose.viewProj);
    gl.uniform2f(u.uDomainKm, this.domain.widthKm, this.domain.heightKm);
    gl.uniform1f(u.uExag, state.exaggeration);
    gl.uniform1f(u.uWidthScale, widthScale);
    gl.uniform3f(u.uCameraPos, pose.position[0], pose.position[1], pose.position[2]);
    gl.uniform3f(u.uFogColor, env.fogColor[0], env.fogColor[1], env.fogColor[2]);
    gl.uniform1f(u.uFogDensity, env.fogDensity);
    const bridgeLift = Math.max(lift * 1.5, 0.0065);
    for (const r of this.ranges) {
      if (r.network === 'railCasing' || r.network === 'railFill') {
        if (state.railways === false || state.roads === false) continue;
        gl.uniform1f(u.uLiftKm, lift * 1.15);
      } else if (r.network === 'powerMajor') {
        if (state.powerLines === false) continue;
        gl.uniform1f(u.uLiftKm, lift * 1.45);
      } else if (r.network === 'bridgeRoad') {
        if (state.roads === false) continue;
        gl.uniform1f(u.uLiftKm, bridgeLift);
      } else if (r.network === 'bridgeRail') {
        if (state.railways === false) continue;
        gl.uniform1f(u.uLiftKm, bridgeLift);
      }
      gl.uniform4f(u.uColor, r.color[0], r.color[1], r.color[2], r.color[3] * layerAlpha);
      gl.drawArrays(gl.TRIANGLES, r.start, r.count);
    }
    // Distribution locale : uniquement les cellules qui intersectent l'emprise visible, sous 48 km.
    if (state.powerLines !== false && pose.distance <= 48 && this.minorCells.length) {
      const halfW = pose.distance * Math.tan(pose.fovY / 2) * pose.aspect * 1.25 + 1;
      const halfH = pose.distance * Math.tan(pose.fovY / 2) * 1.35 + 1;
      const d = this.domain;
      const cx = d.west + (pose.targetX / d.widthKm) * (d.east - d.west);
      const cy = d.south + (pose.targetY / d.heightKm) * (d.north - d.south);
      const lonPad = halfW / ((d.widthKm) / (d.east - d.west));
      const latPad = halfH / ((d.heightKm) / (d.north - d.south));
      const vb: [number, number, number, number] = [cx - lonPad, cy - latPad, cx + lonPad, cy + latPad];
      gl.uniform1f(u.uLiftKm, lift * 1.4);
      gl.uniform4f(u.uColor, 0.937, 0.757, 0.29, 0.55 * layerAlpha);
      for (const c of this.minorCells) {
        if (c.bbox[2] < vb[0] || c.bbox[0] > vb[2] || c.bbox[3] < vb[1] || c.bbox[1] > vb[3]) continue;
        gl.drawArrays(gl.TRIANGLES, c.start, c.count);
      }
    }
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  status(): NetworksStatus {
    return { loaded: this.loaded, error: this.error, railLines: this.railLines, powerLines: this.powerLines, powerMinorLines: this.powerMinorLines, bridgeLines: this.bridgeLines, railVertices: this.railVertices, powerVertices: this.powerVertices, bridgeVertices: this.bridgeVertices };
  }

  dispose(): void {
    if (this.gl) {
      if (this.vao) this.gl.deleteVertexArray(this.vao);
      if (this.vbo) this.gl.deleteBuffer(this.vbo);
      this.gl.deleteProgram(this.program);
    }
    this.vao = null; this.vbo = null; this.loaded = false; this.ready = false;
  }
}
