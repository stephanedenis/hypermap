// Test d'occlusion terrain partagé par les shaders de fragments 3D (détail, bâtiments, réseaux, voirie, bassins).
// Échantillonne le MNT le long du rayon caméra→fragment : si le relief dépasse le rayon avant le fragment,
// celui-ci est masqué (discard). Cela corrige les rubans/objets qui « flottaient » au-dessus de la crête
// (maillage terrain LOD, lift des ponts, précision de profondeur) tout en laissant visibles les ponts réels
// qui dépassent légitimement de la silhouette.
export const TERRAIN_OCCLUSION_FRAGMENT = `
precision highp sampler2D;
float terrainOccluded(vec3 p) {
  vec3 dir = p - uCameraPos;
  float len = length(dir);
  if (len < 0.02) return 0.0;
  for (int i = 1; i <= 12; i++) {
    float t = mix(0.035, 0.90, float(i) / 12.0);
    vec3 q = uCameraPos + dir * t;
    vec2 uv = q.xy / uDomainKm;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) continue;
    float h = textureLod(uHeight, uv, 0.0).r * 0.001 * uExag;
    if (h > q.z + 0.0009 * max(1.0, uExag)) return 1.0;
  }
  return 0.0;
}
`;
