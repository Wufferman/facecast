import type { UVSettings } from '../types';
import { cross, dot, normalize, symmetricEigen3, type V3 } from './linalg';

export interface UVResult {
  /** 2 floats per vertex, 6 per triangle, matching the input triangle soup. */
  uvs: Float32Array;
  /** Width / height of the projected region in model units (1 for box). */
  aspect: number;
}

export const DEFAULT_UV: UVSettings = {
  projection: 'planar',
  rotation: 0,
  scale: 1,
  offset: [0, 0],
  flipU: false,
  flipV: false,
  axis: 'auto',
};

function triNormal(p: ArrayLike<number>, t: number): { n: V3; area: number } {
  const o = t * 9;
  const e1: V3 = [p[o + 3] - p[o], p[o + 4] - p[o + 1], p[o + 5] - p[o + 2]];
  const e2: V3 = [p[o + 6] - p[o], p[o + 7] - p[o + 1], p[o + 8] - p[o + 2]];
  const c = cross(e1, e2);
  const len = Math.hypot(c[0], c[1], c[2]);
  return { n: len > 0 ? [c[0] / len, c[1] / len, c[2] / len] : [0, 0, 0], area: len / 2 };
}

/** Area-weighted average normal; falls back to the least-variance axis for closed shapes. */
export function bestFitNormal(positions: ArrayLike<number>): V3 {
  const triCount = positions.length / 9;
  let sum: V3 = [0, 0, 0];
  for (let t = 0; t < triCount; t++) {
    const { n, area } = triNormal(positions, t);
    sum = [sum[0] + n[0] * area, sum[1] + n[1] * area, sum[2] + n[2] * area];
  }
  const n = normalize(sum);
  if (n[0] !== 0 || n[1] !== 0 || n[2] !== 0) return n;
  // Fall back to PCA of the points: the smallest-variance direction.
  const count = positions.length / 3;
  const mean: V3 = [0, 0, 0];
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) mean[k] += positions[i * 3 + k] / count;
  const cov = new Array(9).fill(0);
  for (let i = 0; i < count; i++) {
    const d = [positions[i * 3] - mean[0], positions[i * 3 + 1] - mean[1], positions[i * 3 + 2] - mean[2]];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) cov[r * 3 + c] += d[r] * d[c];
  }
  return symmetricEigen3(cov).vectors[0];
}

/** Picks the in-plane "up" so that upright screens show upright content. */
export function planeBasis(n: V3): { u: V3; v: V3 } {
  const worldUp: V3 = [0, 1, 0];
  let up: V3 = worldUp;
  if (Math.abs(dot(n, worldUp)) > 0.9) {
    // Facing up or down: "up" on the image points away from the default camera (-Z).
    up = n[1] > 0 ? [0, 0, -1] : [0, 0, 1];
  }
  const u = normalize(cross(up, n));
  const v = cross(n, u);
  return { u, v };
}

function applyTransform(uvs: Float32Array, s: UVSettings) {
  const sc = s.scale > 1e-6 ? s.scale : 1;
  for (let i = 0; i < uvs.length; i += 2) {
    let u = uvs[i];
    let v = uvs[i + 1];
    if (s.flipU) u = 1 - u;
    if (s.flipV) v = 1 - v;
    uvs[i] = (u - 0.5) / sc + 0.5 - s.offset[0];
    uvs[i + 1] = (v - 0.5) / sc + 0.5 - s.offset[1];
  }
}

/** Normalises 2D coordinates to the 0..1 square of their bounds; returns width/height. */
function normalizeBounds(uvs: Float32Array): number {
  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  for (let i = 0; i < uvs.length; i += 2) {
    minU = Math.min(minU, uvs[i]);
    maxU = Math.max(maxU, uvs[i]);
    minV = Math.min(minV, uvs[i + 1]);
    maxV = Math.max(maxV, uvs[i + 1]);
  }
  const w = maxU - minU || 1;
  const h = maxV - minV || 1;
  for (let i = 0; i < uvs.length; i += 2) {
    uvs[i] = (uvs[i] - minU) / w;
    uvs[i + 1] = (uvs[i + 1] - minV) / h;
  }
  return w / h;
}

function rotate2D(uvs: Float32Array, deg: number) {
  if (!deg) return;
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  for (let i = 0; i < uvs.length; i += 2) {
    const u = uvs[i];
    const v = uvs[i + 1];
    uvs[i] = u * c - v * s;
    uvs[i + 1] = u * s + v * c;
  }
}

export function planarUV(positions: ArrayLike<number>, settings: UVSettings): UVResult {
  const n = bestFitNormal(positions);
  const { u, v } = planeBasis(n);
  const count = positions.length / 3;
  const uvs = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const p: V3 = [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]];
    uvs[i * 2] = dot(p, u);
    uvs[i * 2 + 1] = dot(p, v);
  }
  rotate2D(uvs, settings.rotation);
  const aspect = normalizeBounds(uvs);
  applyTransform(uvs, settings);
  return { uvs, aspect };
}

export function boxUV(positions: ArrayLike<number>, settings: UVSettings): UVResult {
  const count = positions.length / 3;
  const triCount = count / 3;
  const uvs = new Float32Array(count * 2);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < positions.length; i++) {
    min = Math.min(min, positions[i]);
    max = Math.max(max, positions[i]);
  }
  for (let t = 0; t < triCount; t++) {
    const { n } = triNormal(positions, t);
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    for (let c = 0; c < 3; c++) {
      const i = t * 3 + c;
      const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      let uu: number, vv: number;
      if (ax >= ay && ax >= az) {
        uu = n[0] > 0 ? -z : z;
        vv = y;
      } else if (ay >= az) {
        uu = x;
        vv = n[1] > 0 ? -z : z;
      } else {
        uu = n[2] > 0 ? x : -x;
        vv = y;
      }
      uvs[i * 2] = uu;
      uvs[i * 2 + 1] = vv;
    }
  }
  rotate2D(uvs, settings.rotation);
  // Box projection shares one scale on both axes so faces line up.
  let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
  for (let i = 0; i < uvs.length; i += 2) {
    minU = Math.min(minU, uvs[i]); maxU = Math.max(maxU, uvs[i]);
    minV = Math.min(minV, uvs[i + 1]); maxV = Math.max(maxV, uvs[i + 1]);
  }
  const ext = Math.max(maxU - minU, maxV - minV, (max - min) * 1e-9) || 1;
  for (let i = 0; i < uvs.length; i += 2) {
    uvs[i] = (uvs[i] - minU) / ext;
    uvs[i + 1] = (uvs[i + 1] - minV) / ext;
  }
  applyTransform(uvs, settings);
  return { uvs, aspect: 1 };
}

export function cylinderAxis(positions: ArrayLike<number>, axis: UVSettings['axis']): V3 {
  if (axis === 'x') return [1, 0, 0];
  if (axis === 'y') return [0, 1, 0];
  if (axis === 'z') return [0, 0, 1];
  // The cylinder axis is perpendicular to every face normal: the least-variance
  // direction of the (area-weighted) normal distribution.
  const triCount = positions.length / 9;
  const cov = new Array(9).fill(0);
  for (let t = 0; t < triCount; t++) {
    const { n, area } = triNormal(positions, t);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) cov[r * 3 + c] += n[r] * n[c] * area;
  }
  const a = symmetricEigen3(cov).vectors[0];
  // Keep a consistent sign (prefer pointing up / +x / +z).
  const major = Math.abs(a[1]) >= Math.abs(a[0]) && Math.abs(a[1]) >= Math.abs(a[2]) ? 1 : Math.abs(a[0]) >= Math.abs(a[2]) ? 0 : 2;
  return a[major] < 0 ? [-a[0], -a[1], -a[2]] : a;
}

export function cylindricalUV(positions: ArrayLike<number>, settings: UVSettings): UVResult {
  const axis = cylinderAxis(positions, settings.axis);
  const count = positions.length / 3;
  // Centre: centroid projected onto the plane perpendicular to the axis.
  const c: V3 = [0, 0, 0];
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) c[k] += positions[i * 3 + k] / count;
  // Fit the centre better: for a partial cylinder the centroid lies off-axis.
  // Average of (p - n * r) is unknown without r, so use normals: centre ≈ p - n * r with
  // r estimated from the spread of points along their normals.
  const triCount = count / 3;
  const { u: refU, v: refV } = planeBasis(axis);
  let sumNx = 0, sumNy = 0;
  for (let t = 0; t < triCount; t++) {
    const { n, area } = triNormal(positions, t);
    sumNx += dot(n, refU) * area;
    sumNy += dot(n, refV) * area;
  }
  // Mean facing direction (around the axis) — angles are measured relative to it.
  const midAngle = Math.atan2(sumNy, sumNx);
  // Least squares circle fit in the plane (Kasa fit).
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxxx = 0, syyy = 0, sxyy = 0, sxxy = 0;
  for (let i = 0; i < count; i++) {
    const p: V3 = [positions[i * 3] - c[0], positions[i * 3 + 1] - c[1], positions[i * 3 + 2] - c[2]];
    const x = dot(p, refU), y = dot(p, refV);
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    sxxx += x * x * x; syyy += y * y * y; sxyy += x * y * y; sxxy += x * x * y;
  }
  const N = count;
  const A = N * sxx - sx * sx;
  const B = N * sxy - sx * sy;
  const C = N * syy - sy * sy;
  const D = 0.5 * (N * sxyy - sx * syy + N * sxxx - sx * sxx);
  const E = 0.5 * (N * sxxy - sy * sxx + N * syyy - sy * syy);
  const det = A * C - B * B;
  let cx = 0, cy = 0;
  if (Math.abs(det) > 1e-12) {
    cx = (D * C - B * E) / det;
    cy = (A * E - B * D) / det;
  }
  const uvs = new Float32Array(count * 2);
  let radiusSum = 0;
  for (let i = 0; i < count; i++) {
    const p: V3 = [positions[i * 3] - c[0], positions[i * 3 + 1] - c[1], positions[i * 3 + 2] - c[2]];
    const x = dot(p, refU) - cx;
    const y = dot(p, refV) - cy;
    radiusSum += Math.hypot(x, y);
    let a = Math.atan2(y, x) - midAngle;
    while (a > Math.PI) a -= 2 * Math.PI;
    while (a < -Math.PI) a += 2 * Math.PI;
    // (u, v, axis) is right-handed, so increasing angle reads left-to-right from outside.
    uvs[i * 2] = a;
    uvs[i * 2 + 1] = dot(p, axis);
  }
  const radius = radiusSum / count || 1;
  for (let i = 0; i < uvs.length; i += 2) uvs[i] *= radius;
  rotate2D(uvs, settings.rotation);
  const aspect = normalizeBounds(uvs);
  applyTransform(uvs, settings);
  return { uvs, aspect };
}

export function projectUV(positions: ArrayLike<number>, settings: UVSettings): UVResult {
  if (positions.length < 9) return { uvs: new Float32Array((positions.length / 3) * 2), aspect: 1 };
  const r = settings.projection === 'box' ? boxUV(positions, settings) : settings.projection === 'cylindrical' ? cylindricalUV(positions, settings) : planarUV(positions, settings);
  return settings.window ? cropUV(r, settings.window) : r;
}

/** Maps a region of the canvas ([x0, y0, x1, y1] in %, y from the top) to the whole canvas. */
export function cropUV(r: UVResult, [x0, y0, x1, y1]: [number, number, number, number]): UVResult {
  const w = Math.max(0.01, (x1 - x0) / 100);
  const h = Math.max(0.01, (y1 - y0) / 100);
  // Canvas y runs down from the top, texture v up from the bottom.
  const u0 = x0 / 100;
  const v0 = 1 - y1 / 100;
  const uvs = r.uvs;
  for (let i = 0; i < uvs.length; i += 2) {
    uvs[i] = (uvs[i] - u0) / w;
    uvs[i + 1] = (uvs[i + 1] - v0) / h;
  }
  return { uvs, aspect: (r.aspect * w) / h };
}

/** Canvas size for a surface: longest side = resolution, matching the region's aspect. */
export function canvasSize(aspect: number, resolution: number): { width: number; height: number } {
  const a = Math.min(16, Math.max(1 / 16, aspect || 1));
  return a >= 1
    ? { width: resolution, height: Math.max(8, Math.round(resolution / a)) }
    : { width: Math.max(8, Math.round(resolution * a)), height: resolution };
}
