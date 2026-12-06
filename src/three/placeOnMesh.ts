/**
 * Where a point in the scene lands on a Surface's canvas: canvas x/y in %, the rotation that
 * makes a direction in the scene read as "up" in the content, and how big the canvas is in
 * scene units there. Lets an agent (or a click) place a logo on a curved or turned part
 * without guessing the UV orientation.
 */
import * as THREE from 'three';

export interface Placement {
  /** Canvas position, % from the left and the top. */
  x: number;
  y: number;
  /** Layer rotation (degrees, clockwise) that makes `up` read as up in the content. */
  rotation: number;
  /** Distance from the given point to the Surface (scene units). */
  distance: number;
  /** The point used: the nearest on the Surface. */
  point: [number, number, number];
  /** Outward normal there. */
  normal: [number, number, number];
  /** The up direction used (scene). */
  up: [number, number, number];
  /** Scene units across the canvas's short side, at this point. */
  shortSide: number;
  /** Width/height stretch of the canvas there (1 = square pixels). */
  stretch: number;
  /** The point is on the canvas (0–100%). */
  inside: boolean;
  /** The canvas is mirrored here (content reads backwards). */
  mirrored: boolean;
  /** The model part there. */
  part: string;
}

/** Default "up" on a face: world up, or away from the default camera on faces looking up or down. */
export function defaultUp(n: THREE.Vector3): THREE.Vector3 {
  if (Math.abs(n.y) > 0.9) return new THREE.Vector3(0, 0, n.y > 0 ? -1 : 1);
  return new THREE.Vector3(0, 1, 0);
}

/**
 * Places `point` on the Surface drawn by `overlays` (its canvas w × h px). `up`: the direction
 * in the scene that should read as up in the content (default: world up, see defaultUp).
 */
export function placeOnOverlays(overlays: THREE.Mesh[], w: number, h: number, point: THREE.Vector3, up?: THREE.Vector3 | null): Placement | null {
  const tri = new THREE.Triangle();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), q = new THREE.Vector3();
  let best: { o: THREE.Mesh; i: [number, number, number]; a: THREE.Vector3; b: THREE.Vector3; c: THREE.Vector3; q: THREE.Vector3; d: number } | null = null;
  for (const o of overlays) {
    o.updateWorldMatrix(true, false);
    const g = o.geometry as THREE.BufferGeometry;
    const pos = g.getAttribute('position');
    if (!pos || !g.getAttribute('uv')) continue;
    const index = g.getIndex();
    const vi = (k: number) => (index ? index.getX(k) : k);
    const count = (index ? index.count : pos.count) / 3;
    for (let t = 0; t < count; t++) {
      const i: [number, number, number] = [vi(t * 3), vi(t * 3 + 1), vi(t * 3 + 2)];
      a.fromBufferAttribute(pos, i[0]).applyMatrix4(o.matrixWorld);
      b.fromBufferAttribute(pos, i[1]).applyMatrix4(o.matrixWorld);
      c.fromBufferAttribute(pos, i[2]).applyMatrix4(o.matrixWorld);
      tri.set(a, b, c);
      if (tri.getArea() <= 0) continue;
      tri.closestPointToPoint(point, q);
      const d = q.distanceTo(point);
      if (!best || d < best.d - 1e-9) best = { o, i, a: a.clone(), b: b.clone(), c: c.clone(), q: q.clone(), d };
    }
  }
  if (!best) return null;
  const { o, i } = best;
  const g = o.geometry as THREE.BufferGeometry;
  const uv = g.getAttribute('uv');
  const bc = new THREE.Vector3();
  new THREE.Triangle(best.a, best.b, best.c).getBarycoord(best.q, bc);
  const U = uv.getX(i[0]) * bc.x + uv.getX(i[1]) * bc.y + uv.getX(i[2]) * bc.z;
  const V = uv.getY(i[0]) * bc.x + uv.getY(i[1]) * bc.y + uv.getY(i[2]) * bc.z;
  // Canvas pixels of the corners (canvas y runs down, uv v up).
  const px = (k: number) => new THREE.Vector2(uv.getX(i[k]) * w, (1 - uv.getY(i[k])) * h);
  const p0 = px(0);
  const c1 = px(1).sub(p0);
  const c2 = px(2).sub(p0);
  const e1 = best.b.clone().sub(best.a);
  const e2 = best.c.clone().sub(best.a);
  const n = e1.clone().cross(e2).normalize();
  const nrm = g.getAttribute('normal');
  if (nrm) {
    const sn = new THREE.Vector3().fromBufferAttribute(nrm, i[0]).applyMatrix3(new THREE.Matrix3().getNormalMatrix(o.matrixWorld));
    if (sn.dot(n) < 0) n.negate();
  }
  // A scene direction in the face's plane, as a canvas direction (pixels).
  const g11 = e1.dot(e1), g12 = e1.dot(e2), g22 = e2.dot(e2);
  const det = g11 * g22 - g12 * g12;
  const toCanvas = (d: THREE.Vector3) => {
    const r1 = d.dot(e1), r2 = d.dot(e2);
    const al = (r1 * g22 - r2 * g12) / det;
    const be = (r2 * g11 - r1 * g12) / det;
    return c1.clone().multiplyScalar(al).add(c2.clone().multiplyScalar(be));
  };
  let upv = (up && up.lengthSq() > 0 ? up.clone() : defaultUp(n)).normalize();
  let inPlane = upv.clone().addScaledVector(n, -upv.dot(n));
  // Up along the normal: fall back to the default.
  if (inPlane.length() < 0.05) {
    upv = defaultUp(n);
    inPlane = upv.clone().addScaledVector(n, -upv.dot(n));
  }
  inPlane.normalize();
  const right = inPlane.clone().cross(n).normalize();
  const dUp = toCanvas(inPlane);
  const dRight = toCanvas(right);
  // Content drawn with rotation r has its up at (sin r, −cos r) on the canvas.
  const r = Math.atan2(dUp.x, -dUp.y);
  const mirrored = dRight.x * Math.cos(r) + dRight.y * Math.sin(r) < 0;
  const perPx = 1 / Math.max(1e-9, dUp.length());
  const stretch = dRight.length() / Math.max(1e-9, dUp.length());
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  let deg = Math.round(((r * 180) / Math.PI) * 10) / 10;
  if (deg <= -180) deg += 360;
  return {
    x: Math.round(U * 1000) / 10,
    y: Math.round((1 - V) * 1000) / 10,
    rotation: deg === 0 ? 0 : deg,
    distance: Number(best.d.toPrecision(3)),
    point: best.q.toArray().map(r3) as [number, number, number],
    normal: n.toArray().map(r3) as [number, number, number],
    up: inPlane.toArray().map(r3) as [number, number, number],
    shortSide: Number((Math.min(w, h) * perPx).toPrecision(3)),
    stretch: Math.round(stretch * 100) / 100,
    inside: U >= 0 && U <= 1 && V >= 0 && V <= 1,
    mirrored,
    part: (o.parent?.name || o.name || '').trim(),
  };
}
