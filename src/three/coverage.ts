import * as THREE from 'three';
import type { Engine } from './engine';

/** How far above a Surface another part may sit and still cover it (scene units; models have radius 1). */
const REACH = 0.25;
const twoSided = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });

function shown(o: THREE.Object3D | null): boolean {
  for (let n = o; n; n = n.parent) if (!n.visible) return false;
  return true;
}

function seeThrough(m: THREE.Mesh): boolean {
  const mats = Array.isArray(m.material) ? m.material : [m.material];
  return mats.some((x) => !!x && (x.transparent || x.opacity < 1 || ((x as THREE.MeshPhysicalMaterial).transmission ?? 0) > 0));
}

/**
 * Finds what lies on top of a Surface: a ray from a point along its outward normal that hits
 * another part close by means that part (a bezel, a shell, a lid) covers the point, whatever
 * the camera does. See-through parts (cover glass) don't cover.
 */
export class CoverTest {
  private targets: THREE.Mesh[];
  private restore: (() => void)[] = [];
  private ray = new THREE.Raycaster();
  private origin = new THREE.Vector3();

  constructor(engine: Engine, own: Set<THREE.Object3D | undefined>) {
    this.targets = engine.meshes.filter((m) => !own.has(m) && shown(m) && !engine.hiddenMeshes.has(m) && !seeThrough(m));
    // Thin shells are often one-sided: rays from below must hit them too.
    for (const m of this.targets) {
      const prev = m.material;
      m.material = twoSided;
      this.restore.push(() => void (m.material = prev));
    }
    this.ray.far = REACH;
  }

  /** The part covering the world point p with outward normal n, or null. */
  covered(p: THREE.Vector3, n: THREE.Vector3): THREE.Mesh | null {
    this.origin.copy(p).addScaledVector(n, 0.002);
    this.ray.set(this.origin, n);
    const hit = this.ray.intersectObjects(this.targets, false)[0];
    return (hit?.object as THREE.Mesh) ?? null;
  }

  /** Puts the materials back; call when done (synchronously, before the next frame). */
  done() {
    for (const r of this.restore) r();
    this.restore = [];
  }
}

export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface CanvasCoverage {
  samples: number;
  covered: number;
  /** Part name → covered samples. */
  by: Map<THREE.Mesh, number>;
  /** Canvas regions (in % of the canvas, x from the left, y from the top): around what is not covered, and around what is. */
  visible: Box | null;
  hidden: Box | null;
}

/** Points of a triangle: centres of an L × L subdivision (L² barycentric weights). */
const lattices = new Map<number, [number, number][]>();
export function lattice(L: number): [number, number][] {
  const known = lattices.get(L);
  if (known) return known;
  const out: [number, number][] = [];
  for (let i = 0; i < L; i++)
    for (let j = 0; j < L - i; j++) {
      out.push([(i + 1 / 3) / L, (j + 1 / 3) / L]);
      if (i + j < L - 1) out.push([(i + 2 / 3) / L, (j + 2 / 3) / L]);
    }
  lattices.set(L, out);
  return out;
}

/** Samples about 400 points over a Surface's overlays (more on big faces) and tells which part of its canvas is covered. */
export function canvasCoverage(engine: Engine, overlays: THREE.Mesh[], own: Set<THREE.Object3D | undefined>, budget = 400): CanvasCoverage {
  const out: CanvasCoverage = { samples: 0, covered: 0, by: new Map(), visible: null, hidden: null };
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3(), n = new THREE.Vector3(), sn = new THREE.Vector3();
  type T = { o: THREE.Mesh; t: number; area: number };
  const tris: T[] = [];
  let total = 0;
  for (const o of overlays) {
    o.updateWorldMatrix(true, false);
    const g = o.geometry as THREE.BufferGeometry;
    const pos = g.getAttribute('position');
    if (!pos || !g.getAttribute('uv')) continue;
    const index = g.getIndex();
    const count = (index ? index.count : pos.count) / 3;
    const vi = (k: number) => (index ? index.getX(k) : k);
    // Very dense overlays: every k-th triangle is plenty.
    const stride = Math.max(1, Math.floor(count / budget));
    for (let t = 0; t < count; t += stride) {
      a.fromBufferAttribute(pos, vi(t * 3)).applyMatrix4(o.matrixWorld);
      b.fromBufferAttribute(pos, vi(t * 3 + 1)).applyMatrix4(o.matrixWorld);
      c.fromBufferAttribute(pos, vi(t * 3 + 2)).applyMatrix4(o.matrixWorld);
      const area = n.subVectors(b, a).cross(p.subVectors(c, a)).length() / 2;
      if (area > 0) {
        tris.push({ o, t, area });
        total += area;
      }
    }
  }
  if (!tris.length) return out;
  const test = new CoverTest(engine, own);
  const vis: Box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  const hid: Box = { ...vis };
  const grow = (b: Box, x: number, y: number) => {
    b.x0 = Math.min(b.x0, x);
    b.x1 = Math.max(b.x1, x);
    b.y0 = Math.min(b.y0, y);
    b.y1 = Math.max(b.y1, y);
  };
  try {
    for (const { o, t, area } of tris) {
      const g = o.geometry as THREE.BufferGeometry;
      const pos = g.getAttribute('position');
      const uv = g.getAttribute('uv');
      const nrm = g.getAttribute('normal');
      const index = g.getIndex();
      const vi = (k: number) => (index ? index.getX(k) : k);
      const [ia, ib, ic] = [vi(t * 3), vi(t * 3 + 1), vi(t * 3 + 2)];
      a.fromBufferAttribute(pos, ia).applyMatrix4(o.matrixWorld);
      b.fromBufferAttribute(pos, ib).applyMatrix4(o.matrixWorld);
      c.fromBufferAttribute(pos, ic).applyMatrix4(o.matrixWorld);
      n.subVectors(b, a).cross(p.subVectors(c, a)).normalize();
      if (nrm) {
        sn.fromBufferAttribute(nrm, ia).applyMatrix3(new THREE.Matrix3().getNormalMatrix(o.matrixWorld));
        if (sn.dot(n) < 0) n.negate();
      }
      const L = Math.max(1, Math.min(24, Math.round(Math.sqrt((budget * area) / total))));
      for (const [wb, wc] of lattice(L)) {
        const wa = 1 - wb - wc;
        const u = uv.getX(ia) * wa + uv.getX(ib) * wb + uv.getX(ic) * wc;
        const v = uv.getY(ia) * wa + uv.getY(ib) * wb + uv.getY(ic) * wc;
        // Outside the canvas nothing is drawn: not part of the question.
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;
        p.set(0, 0, 0).addScaledVector(a, wa).addScaledVector(b, wb).addScaledVector(c, wc);
        out.samples++;
        const hit = test.covered(p, n);
        if (hit) {
          out.covered++;
          out.by.set(hit, (out.by.get(hit) ?? 0) + 1);
          grow(hid, u * 100, (1 - v) * 100);
        } else grow(vis, u * 100, (1 - v) * 100);
      }
    }
  } finally {
    test.done();
  }
  if (vis.x1 >= vis.x0) out.visible = vis;
  if (hid.x1 >= hid.x0) out.hidden = hid;
  return out;
}
