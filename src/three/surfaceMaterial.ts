import * as THREE from 'three';
import type { ScreenLook, SurfaceMaterial } from '../types';

const LOOK_ID: Record<ScreenLook, number> = { none: 0, lcd: 1, oled: 2, pixel: 3 };

interface LookUniforms {
  uLook: { value: number };
  uGrid: { value: THREE.Vector2 };
  /** How much the content is shown as light (0 = printed and lit, 1 = a display). */
  uShow: { value: number };
  /** Brightness over the exact colours (1 = exact; more glows). */
  uGlow: { value: number };
}

/** Tone mapping as the final pass applies it: every Surface shares these. */
export const TONE_ID = { none: 0, aces: 1, agx: 2, neutral: 3 } as const;
export const toneUniforms = { uTone: { value: 1 as number }, uExposure: { value: 1 } };

type M3 = number[][]; // three columns, as GLSL mat3(vec3(col0), vec3(col1), vec3(col2))
function inverse3(m: M3): M3 {
  const [a, b, c] = m; // columns
  const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - b[0] * (a[1] * c[2] - a[2] * c[1]) + c[0] * (a[1] * b[2] - a[2] * b[1]);
  // Rows of the inverse are the cross products of columns, over det; as columns, transpose.
  const cross = (u: number[], v: number[]) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const r = [cross(b, c), cross(c, a), cross(a, b)].map((row) => row.map((x) => x / det));
  return [0, 1, 2].map((col) => [r[0][col], r[1][col], r[2][col]]);
}
const glslMat = (m: M3) => `mat3(${m.map((col) => `vec3(${col.map((x) => x.toPrecision(9)).join(', ')})`).join(', ')})`;
const ACES_IN: M3 = [[0.59719, 0.076, 0.0284], [0.35458, 0.90834, 0.13383], [0.04823, 0.01566, 0.83777]];
const ACES_OUT: M3 = [[1.60475, -0.10208, -0.00327], [-0.53108, 1.10813, -0.07276], [-0.07367, -0.00605, 1.07602]];
const TO_2020: M3 = [[0.6274, 0.0691, 0.0164], [0.3293, 0.9195, 0.088], [0.0433, 0.0113, 0.8956]];
const TO_SRGB: M3 = [[1.6605, -0.1246, -0.0182], [-0.5876, 1.1329, -0.1006], [-0.0728, -0.0083, 1.1187]];
const AGX_IN: M3 = [[0.856627153315983, 0.137318972929847, 0.11189821299995], [0.0951212405381588, 0.761241990602591, 0.0767994186031903], [0.0482516061458583, 0.101439036467562, 0.811302368396859]];
const AGX_OUT: M3 = [[1.1271005818144368, -0.1413297634984383, -0.14132976349843826], [-0.11060664309660323, 1.157823702216272, -0.11060664309660294], [-0.016493938717834573, -0.016493938717834257, 1.2519364065950405]];

/**
 * GLSL: the scene's tone mapping (exposure already applied), as three.js does it, and its
 * inverse: the light that comes out as a given colour on the screen. Displays use it to show
 * their content in exactly its colours, whatever the tone mapping and exposure. The inverse is
 * worked out step by step (matrices and per-channel curves undone); colours the tone mapping
 * cannot show (very saturated, bright ones under ACES and AgX) are then refined to the
 * nearest it can.
 */
const TONE_GLSL = `
uniform int uTone;
uniform float uExposure;
const mat3 FC_ACES_IN = ${glslMat(ACES_IN)};
const mat3 FC_ACES_OUT = ${glslMat(ACES_OUT)};
const mat3 FC_ACES_IN_INV = ${glslMat(inverse3(ACES_IN))};
const mat3 FC_ACES_OUT_INV = ${glslMat(inverse3(ACES_OUT))};
const mat3 FC_TO_2020 = ${glslMat(TO_2020)};
const mat3 FC_TO_SRGB = ${glslMat(TO_SRGB)};
const mat3 FC_AGX_IN = ${glslMat(AGX_IN)};
const mat3 FC_AGX_OUT = ${glslMat(AGX_OUT)};
const mat3 FC_AGX_BACK = ${glslMat(inverse3(TO_2020).map((_, i) => [0, 1, 2].map((r) => {
  // inverse(AGX_IN · TO_2020) = inverse(TO_2020) · inverse(AGX_IN)
  const A = inverse3(TO_2020), B = inverse3(AGX_IN);
  return A[0][r] * B[i][0] + A[1][r] * B[i][1] + A[2][r] * B[i][2];
})))};
const mat3 FC_AGX_UNOUT = ${glslMat(inverse3(AGX_OUT))};
const mat3 FC_TO_SRGB_INV = ${glslMat(inverse3(TO_SRGB))};
vec3 fcAces(vec3 c) {
  vec3 v = FC_ACES_IN * (c / 0.6);
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return clamp(FC_ACES_OUT * (a / b), 0.0, 1.0);
}
vec3 fcAgxCurve(vec3 x) {
  vec3 x2 = x * x; vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
vec3 fcAgx(vec3 c) {
  vec3 v = FC_AGX_IN * (FC_TO_2020 * c);
  v = clamp((log2(max(v, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0);
  v = FC_AGX_OUT * fcAgxCurve(v);
  return clamp(FC_TO_SRGB * pow(max(v, 0.0), vec3(2.2)), 0.0, 1.0);
}
vec3 fcNeutral(vec3 c) {
  float x = min(c.r, min(c.g, c.b));
  c -= x < 0.08 ? x - 6.25 * x * x : 0.04;
  float peak = max(c.r, max(c.g, c.b));
  if (peak < 0.76) return c;
  float newPeak = 1.0 - 0.0576 / (peak - 0.52);
  c *= newPeak / peak;
  return mix(c, vec3(newPeak), 1.0 - 1.0 / (0.15 * (peak - newPeak) + 1.0));
}
vec3 fcTone(vec3 c) {
  if (uTone == 1) return fcAces(c);
  if (uTone == 2) return fcAgx(c);
  if (uTone == 3) return fcNeutral(c);
  return clamp(c, 0.0, 1.0);
}
// Step by step back through the tone mapping (exact where the colour can be shown).
vec3 fcUntoneDirect(vec3 t) {
  if (uTone == 1) {
    vec3 y = min(FC_ACES_OUT_INV * t, vec3(1.0));
    vec3 A = 1.0 - 0.983729 * y;
    vec3 B = 0.0245786 - 0.4329510 * y;
    vec3 C = -(0.000090537 + 0.238081 * y);
    vec3 v = (-B + sqrt(max(B * B - 4.0 * A * C, 0.0))) / (2.0 * max(A, vec3(1e-6)));
    return max(FC_ACES_IN_INV * v * 0.6, 0.0);
  }
  if (uTone == 2) {
    vec3 y = FC_AGX_UNOUT * pow(max(FC_TO_SRGB_INV * t, 0.0), vec3(1.0 / 2.2));
    y = clamp(y, vec3(-0.00232), vec3(0.99856));
    vec3 x = vec3(0.5);
    for (int i = 0; i < 8; i++) {
      vec3 x2 = x * x; vec3 x4 = x2 * x2;
      vec3 d = 93.0 * x4 * x - 200.7 * x4 + 127.84 * x2 * x - 20.604 * x2 + 0.8596 * x + 0.1191;
      x = clamp(x - (fcAgxCurve(x) - y) / max(d, vec3(1e-3)), 0.0, 1.0);
    }
    return max(FC_AGX_BACK * exp2(x * 16.5 - 12.47393), 0.0);
  }
  if (uTone == 3) {
    vec3 c = t;
    float np = max(c.r, max(c.g, c.b));
    if (np >= 0.76) {
      float peak = 0.52 + 0.0576 / (1.0 - np);
      float g = 1.0 - 1.0 / (0.15 * (peak - np) + 1.0);
      c = (c - np * g) / (1.0 - g) * peak / np;
    }
    float mn = min(c.r, min(c.g, c.b));
    float x = mn < 0.04 ? sqrt(max(mn, 0.0) / 6.25) : mn + 0.04;
    return max(c + (x < 0.08 ? x - 6.25 * x * x : 0.04), 0.0);
  }
  return t;
}
float fcMiss(vec3 y, vec3 t) { vec3 d = fcTone(exp(y)) - t; return dot(d, d); }
// Gauss-Newton in log space (light stays positive) towards the nearest colour the tone mapping shows.
vec4 fcRefine(vec3 y, vec3 t) {
  float e = fcMiss(y, t);
  for (int k = 0; k < 4; k++) {
    if (e < 2e-6) break;
    vec3 f = fcTone(exp(y)) - t;
    mat3 J = mat3((fcTone(exp(y + vec3(0.01, 0.0, 0.0))) - t - f) / 0.01, (fcTone(exp(y + vec3(0.0, 0.01, 0.0))) - t - f) / 0.01, (fcTone(exp(y + vec3(0.0, 0.0, 0.01))) - t - f) / 0.01);
    vec3 d = clamp(-(inverse(transpose(J) * J + mat3(1e-4)) * (transpose(J) * f)), -3.0, 3.0);
    float s = 1.0;
    for (int q = 0; q < 3; q++) {
      vec3 ny = clamp(y + s * d, -12.0, 8.0);
      float ne = fcMiss(ny, t);
      if (ne < e) { y = ny; e = ne; break; }
      s *= 0.5;
    }
  }
  return vec4(y, e);
}
// The light (before exposure and tone mapping) that is shown as colour t (linear).
vec3 fcUntone(vec3 t) {
  // Neutral only approaches white; the others reach it.
  t = clamp(t, 0.0, uTone == 3 ? 0.985 : 1.0);
  vec3 x = fcUntoneDirect(t);
  if (uTone != 0) {
    vec4 r = fcRefine(log(max(x, vec3(1e-4))), t);
    // Still off (beyond reach): a second start, from the colour itself; keep the nearer.
    if (r.w > 1e-4) {
      vec4 r2 = fcRefine(log(max(t, vec3(1e-4))), t);
      if (r2.w < r.w) r = r2;
    }
    x = exp(r.xyz);
  }
  return x / max(uExposure, 1e-4);
}
`;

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
  const uniforms: LookUniforms = { uLook: { value: 0 }, uGrid: { value: new THREE.Vector2(160, 90) }, uShow: { value: 1 }, uGlow: { value: 1 } };
  mat.userData.look = uniforms;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uLook = uniforms.uLook;
    shader.uniforms.uGrid = uniforms.uGrid;
    shader.uniforms.uShow = uniforms.uShow;
    shader.uniforms.uGlow = uniforms.uGlow;
    shader.uniforms.uTone = toneUniforms.uTone;
    shader.uniforms.uExposure = toneUniforms.uExposure;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        'void main() {',
        `uniform int uLook;
uniform vec2 uGrid;
uniform float uShow;
uniform float uGlow;
${TONE_GLSL}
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
  // Content shown as light is not lit as well (that washed colours out).
  diffuseColor.rgb *= fcLookMask( vMapUv ) * ( 1.0 - uShow );
#endif`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#ifdef USE_EMISSIVEMAP
  vec4 emissiveColor = texture2D( emissiveMap, fcUv( vEmissiveMapUv ) );
  // Exactly the content's colours on screen at uGlow 1, brighter above.
  totalEmissiveRadiance = fcUntone( emissiveColor.rgb ) * fcLookMask( vEmissiveMapUv ) * uShow * uGlow;
#endif`,
      );
  };
  return mat;
}

/**
 * The share of a material's light that may bloom: 1 for anything but a Surface; a display in
 * exact colours none of it, one glowing above 1 only the extra.
 */
export function bloomShare(m: THREE.Material): number {
  const look = m.userData.look as LookUniforms | undefined;
  if (!look || look.uShow.value <= 0) return 1;
  return 1 - 1 / look.uGlow.value;
}

export function updateSurfaceMaterial(mat: THREE.MeshPhysicalMaterial, m: SurfaceMaterial, emissive: number, aspect: number) {
  // emissive: 0 = printed (lit), 1 = a display in the content's exact colours, more = brighter.
  const e = Math.max(0, emissive);
  mat.emissiveIntensity = e > 0 ? 1 : 0;
  const look0 = mat.userData.look as LookUniforms;
  look0.uShow.value = Math.min(1, e);
  look0.uGlow.value = Math.max(1, e);
  mat.roughness = m.glass ? Math.min(m.roughness, 0.25) : m.roughness;
  mat.metalness = 0;
  // A display's pixels don't reflect; its cover glass reflects like anti-glare glass (head-on
  // only a trace, so the content's colours hold; it still glints at grazing angles).
  const show = Math.min(1, e);
  mat.specularIntensity = 1 - show;
  mat.clearcoat = m.glass ? 1 - 0.75 * show : 0;
  mat.clearcoatRoughness = 0.06;
  mat.envMapIntensity = m.glass ? 1 : 0.6;
  const look = mat.userData.look as LookUniforms;
  look.uLook.value = LOOK_ID[m.look] ?? 0;
  const d = Math.max(4, m.pixelDensity);
  look.uGrid.value.set(aspect >= 1 ? d : d * aspect, aspect >= 1 ? d / aspect : d);
}
