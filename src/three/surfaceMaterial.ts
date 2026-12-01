import * as THREE from 'three';
import type { ScreenLook, SurfaceMaterial } from '../types';

const LOOK_ID: Record<ScreenLook, number> = { none: 0, lcd: 1, oled: 2, pixel: 3 };

interface LookUniforms {
  uLook: { value: number };
  uGrid: { value: THREE.Vector2 };
}

/**
 * Physical material for Surface overlays. The composited canvas drives both the
 * color map and the emissive map; an injected shader chunk adds optional
 * pixel-grid looks (LCD subpixels, OLED dots, square pixels) that fade out
 * when cells get smaller than a few screen pixels to avoid moiré.
 */
export function createSurfaceMaterial(texture: THREE.Texture): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    map: texture,
    emissiveMap: texture,
    emissive: new THREE.Color(1, 1, 1),
    color: new THREE.Color(1, 1, 1),
    transparent: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.FrontSide,
  });
  const uniforms: LookUniforms = { uLook: { value: 0 }, uGrid: { value: new THREE.Vector2(160, 90) } };
  mat.userData.look = uniforms;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLook = uniforms.uLook;
    shader.uniforms.uGrid = uniforms.uGrid;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `uniform int uLook;
uniform vec2 uGrid;
vec3 fcLookMask(vec2 uv) {
  if (uLook == 0) return vec3(1.0);
  vec2 g = uv * uGrid;
  vec2 cell = fract(g);
  vec3 m;
  if (uLook == 1) {
    float idx = floor(cell.x * 3.0);
    m = vec3(idx < 0.5 ? 1.0 : 0.0, (idx > 0.5 && idx < 1.5) ? 1.0 : 0.0, idx > 1.5 ? 1.0 : 0.0);
    float sub = fract(cell.x * 3.0);
    m *= smoothstep(0.0, 0.15, sub) * smoothstep(1.0, 0.85, sub) * smoothstep(0.0, 0.08, cell.y) * smoothstep(1.0, 0.92, cell.y);
    m *= 3.2;
  } else if (uLook == 2) {
    float d = length(cell - 0.5);
    m = vec3(smoothstep(0.46, 0.3, d)) * 2.0;
  } else {
    vec2 e = smoothstep(0.0, 0.08, cell) * smoothstep(1.0, 0.92, cell);
    m = vec3(e.x * e.y) * 1.2;
  }
  vec2 fw = fwidth(g);
  float fade = clamp(max(fw.x, fw.y) * 2.0 - 0.6, 0.0, 1.0);
  return mix(m, vec3(1.0), fade);
}
vec2 fcUv(vec2 uv) {
  return uLook == 0 ? uv : (floor(uv * uGrid) + 0.5) / uGrid;
}
void main() {`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, fcUv( vMapUv ) );
  diffuseColor *= sampledDiffuseColor;
  diffuseColor.rgb *= fcLookMask( vMapUv );
#endif`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#ifdef USE_EMISSIVEMAP
  vec4 emissiveColor = texture2D( emissiveMap, fcUv( vEmissiveMapUv ) );
  totalEmissiveRadiance *= emissiveColor.rgb * fcLookMask( vEmissiveMapUv );
#endif`,
      );
  };
  return mat;
}

export function updateSurfaceMaterial(mat: THREE.MeshPhysicalMaterial, m: SurfaceMaterial, emissive: number, aspect: number) {
  mat.emissiveIntensity = Math.max(0, emissive);
  mat.roughness = m.glass ? Math.min(m.roughness, 0.25) : m.roughness;
  mat.metalness = 0;
  mat.clearcoat = m.glass ? 1 : 0;
  mat.clearcoatRoughness = 0.04;
  mat.envMapIntensity = m.glass ? 1 : 0.6;
  const look = mat.userData.look as LookUniforms;
  look.uLook.value = LOOK_ID[m.look] ?? 0;
  const d = Math.max(4, m.pixelDensity);
  look.uGrid.value.set(aspect >= 1 ? d : d * aspect, aspect >= 1 ? d / aspect : d);
}
