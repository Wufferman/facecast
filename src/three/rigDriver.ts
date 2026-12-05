import * as THREE from 'three';
import type { Rig } from '../types';
import { axisIndex, rigAnimated, rigAt, stretchCoord } from '../core/rigs';
import { originalGeometries } from './sceneObject';
import { splitAtPlanes } from './splitZone';

/** How the driver finds what a rig moves (the editor's engine and the HTML player differ). */
export interface RigHost {
  /** Meshes a 'move' rig moves. */
  meshesOf(rig: Rig): THREE.Mesh[];
  /** Every mesh of the object a 'stretch' rig stretches. */
  objectMeshes(rig: Rig): THREE.Mesh[];
  /** The object root of a mesh: its local space is the rig's space. */
  rootOf(mesh: THREE.Mesh): THREE.Object3D | null;
  /**
   * Where a pressed button's mesh sits unpressed (see PressDriver). The press pushes along the
   * posed part, so its offset is added after the rig instead of being turned again by it.
   */
  basePosition?(mesh: THREE.Mesh): THREE.Vector3 | undefined;
}

interface Driven {
  /** matrixAutoUpdate before the rig took the mesh over. */
  auto: boolean;
  root: THREE.Object3D;
  /** Move rigs on this mesh, in list order. */
  moves: Rig[];
  /** Stretch rigs of its object. */
  stretches: Rig[];
}

interface Deformed {
  original: THREE.BufferGeometry;
  geometry: THREE.BufferGeometry;
  rest: Float32Array;
  restNormal: Float32Array | null;
  /** Key of the deformation currently in the vertices. */
  key: string;
  /** Key of the zone planes the triangles were split at. */
  split: string;
}

/** The plane row (axis coordinate in a geometry's space) and a key of it for re-splitting. */
function axisRow(M: THREE.Matrix4, k: number): [number, number, number, number] {
  const m = M.elements;
  return [m[k], m[4 + k], m[8 + k], m[12 + k]];
}
const splitKey = (row: number[], a: number, b: number) => `${a},${b},${row.map((v) => v.toFixed(6)).join(',')}`;

const D2R = Math.PI / 180;
const UNIT = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];

/** Transform of `node` in `root`'s space, from the nodes' own transforms (no world matrices needed). */
function relMatrix(node: THREE.Object3D | null, root: THREE.Object3D, out = new THREE.Matrix4()): THREE.Matrix4 {
  out.identity();
  for (let n = node; n && n !== root; n = n.parent) {
    if (n.matrixAutoUpdate) n.updateMatrix();
    out.premultiply(n.matrix);
  }
  return out;
}

/** A position (and normal) attribute the driver may write floats into. */
function plainAttr(g: THREE.BufferGeometry, name: string): THREE.BufferAttribute | null {
  const a = g.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
  if (!a) return null;
  if (!(a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute && a.array instanceof Float32Array && a.itemSize === 3 && !a.normalized) return a as THREE.BufferAttribute;
  // Quantized (meshopt) or interleaved: unpack once into plain floats.
  const out = new Float32Array(a.count * 3);
  for (let i = 0; i < a.count; i++) {
    out[i * 3] = a.getX(i);
    out[i * 3 + 1] = a.getY(i);
    out[i * 3 + 2] = a.getZ(i);
  }
  const attr = new THREE.BufferAttribute(out, 3);
  g.setAttribute(name, attr);
  return attr;
}

/**
 * Moves and stretches parts of models over time (doc.rigs). Moves set mesh matrices (no
 * geometry work); a stretch shifts the meshes beyond its zone the same way and only rewrites
 * the vertices of meshes that reach into the zone, and only when the stretch changes. Overlays
 * (Surfaces, material regions, the selection) are children of their mesh and follow; stretched
 * ones are stretched too.
 */
export class RigDriver {
  private driven = new Map<THREE.Mesh, Driven>();
  private deformed = new Map<THREE.Mesh, Deformed>();
  private overlayRest = new WeakMap<THREE.BufferGeometry, { pos: Float32Array; normal: Float32Array | null; key: string; split: string }>();
  private rigs: Rig[] = [];
  private host: RigHost | null = null;
  private lastList: Rig[] | undefined;
  private lastVersion = -1;
  private animatedCount = 0;
  /** The pose must be (re)applied even if time didn't change. */
  dirty = false;
  private lastT = 0;
  /** Changes whenever what the rigs put on screen changes (for shadow updates). */
  key = '';

  get active(): boolean {
    return this.driven.size > 0;
  }
  /** Some rig changes over time. */
  get animated(): boolean {
    return this.animatedCount > 0;
  }

  /** Takes the rig list (cheap when unchanged). */
  sync(list: Rig[] | undefined, version: number, host: RigHost): boolean {
    if (list === this.lastList && version === this.lastVersion) return false;
    this.lastList = list;
    this.lastVersion = version;
    this.rigs = list ?? [];
    this.host = host;
    this.animatedCount = this.rigs.filter(rigAnimated).length;
    const want = new Map<THREE.Mesh, Driven>();
    const entry = (mesh: THREE.Mesh) => {
      let d = want.get(mesh);
      if (!d) {
        const root = host.rootOf(mesh);
        if (!root) return null;
        d = { auto: this.driven.get(mesh)?.auto ?? mesh.matrixAutoUpdate, root, moves: [], stretches: [] };
        want.set(mesh, d);
      }
      return d;
    };
    for (const r of this.rigs) {
      const meshes = r.kind === 'move' ? host.meshesOf(r) : host.objectMeshes(r);
      for (const m of meshes) {
        const d = entry(m);
        if (!d) continue;
        if (r.kind === 'move') d.moves.push(r);
        else d.stretches.push(r);
      }
    }
    // Release meshes no rig drives any more.
    for (const [mesh, d] of this.driven) {
      if (want.has(mesh)) continue;
      this.release(mesh, d);
    }
    for (const [mesh, d] of want) {
      if (!d.stretches.length && this.deformed.has(mesh)) this.undeform(mesh);
      mesh.matrixAutoUpdate = false;
      // Kept in exported files (glTF extras) so players find what each rig moves.
      if (d.moves.length) mesh.userData.rigIds = d.moves.map((r) => r.id);
      else delete mesh.userData.rigIds;
    }
    this.driven = want;
    this.dirty = true;
    return true;
  }

  private release(mesh: THREE.Mesh, d: Driven) {
    this.undeform(mesh);
    delete mesh.userData.rigIds;
    mesh.matrixAutoUpdate = d.auto;
    mesh.updateMatrix();
    mesh.matrixWorldNeedsUpdate = true;
  }

  private undeform(mesh: THREE.Mesh) {
    const def = this.deformed.get(mesh);
    if (!def) return;
    this.restoreOverlays(mesh);
    if (mesh.geometry === def.geometry) mesh.geometry = def.original;
    originalGeometries.delete(mesh);
    def.geometry.disposeBoundsTree?.();
    def.geometry.dispose();
    mesh.frustumCulled = true;
    this.deformed.delete(mesh);
  }

  private restoreOverlays(mesh: THREE.Mesh) {
    for (const c of mesh.children) {
      const o = c as THREE.Mesh;
      const rest = o.isMesh ? this.overlayRest.get(o.geometry) : undefined;
      if (rest) this.restoreOverlay(o.geometry, rest);
    }
  }

  private restoreOverlay(g: THREE.BufferGeometry, rest: { pos: Float32Array; normal: Float32Array | null; key: string }) {
    (g.getAttribute('position') as THREE.BufferAttribute).array.set(rest.pos);
    g.getAttribute('position').needsUpdate = true;
    if (rest.normal) {
      (g.getAttribute('normal') as THREE.BufferAttribute).array.set(rest.normal);
      g.getAttribute('normal').needsUpdate = true;
    }
    rest.key = '';
  }

  /**
   * Puts every driven mesh at rest: original transform, unstretched vertices. Call before
   * building geometry from the meshes (overlays, selections) or exporting a file for a player;
   * the pose comes back on the next apply.
   */
  toRest() {
    if (!this.driven.size) return;
    for (const [mesh] of this.driven) {
      mesh.updateMatrix();
      mesh.matrixWorldNeedsUpdate = true;
      const def = this.deformed.get(mesh);
      if (!def) continue;
      this.restoreOverlays(mesh);
      // The file's own geometry: what overlays, selections and exports are built from.
      mesh.geometry = def.original;
      def.key = '';
    }
    this.dirty = true;
  }

  /** Applies the rigs at the last time again (after toRest). */
  reapply(refit = true): string {
    return this.apply(this.lastT, refit);
  }

  /**
   * Poses everything at time t. `refit` refreshes the picking acceleration of stretched meshes
   * (skip it while playing: nobody clicks a moving bellows). Returns a key of the pose.
   */
  apply(t: number, refit = true): string {
    this.lastT = t;
    this.dirty = false;
    if (!this.driven.size) {
      this.key = '';
      return '';
    }
    const poses = new Map<Rig, ReturnType<typeof rigAt>>();
    const pose = (r: Rig) => {
      let p = poses.get(r);
      if (!p) poses.set(r, (p = rigAt(r, t)));
      return p;
    };
    let key = '';
    for (const r of this.rigs) {
      const p = pose(r);
      key += `${p.offset.join(',')}|${p.rotation.join(',')}|${p.stretch};`;
    }
    const L = new THREE.Matrix4();
    const P = new THREE.Matrix4();
    const A = new THREE.Matrix4();
    const X = new THREE.Matrix4();
    const tmp = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const v = new THREE.Vector3();
    const box = new THREE.Box3();
    for (const [mesh, d] of this.driven) {
      // L: the mesh's own transform (from its properties: clips move those), without a press.
      const base = this.host?.basePosition?.(mesh);
      L.compose(base ?? mesh.position, mesh.quaternion, mesh.scale);
      relMatrix(mesh.parent, d.root, P);
      A.multiplyMatrices(P, L);
      X.identity();
      // Moves: around the pivot, in object space.
      for (const r of d.moves) {
        const p = pose(r);
        const k = axisIndex(r.axis);
        const s = new THREE.Vector3(1, 1, 1);
        s.setComponent(k, p.stretch);
        tmp.compose(v.set(0, 0, 0), q.setFromEuler(e.set(p.rotation[0] * D2R, p.rotation[1] * D2R, p.rotation[2] * D2R)), s);
        tmp.premultiply(new THREE.Matrix4().makeTranslation(r.pivot[0] + p.offset[0], r.pivot[1] + p.offset[1], r.pivot[2] + p.offset[2]));
        tmp.multiply(new THREE.Matrix4().makeTranslation(-r.pivot[0], -r.pivot[1], -r.pivot[2]));
        X.premultiply(tmp);
      }
      // Stretches: beyond the zone a shift; reaching into it, the vertices.
      let deform: Rig | null = null;
      for (const r of d.stretches) {
        const s = pose(r).stretch;
        const k = axisIndex(r.axis);
        const rest = this.deformed.get(mesh)?.original ?? mesh.geometry;
        if (!rest.boundingBox) rest.computeBoundingBox();
        box.copy(rest.boundingBox!).applyMatrix4(A);
        const [a, b] = r.zone;
        const lo = box.min.getComponent(k);
        const hi = box.max.getComponent(k);
        const eps = (b - a) * 1e-4 + 1e-6;
        if (hi <= a + eps || lo >= b - eps) {
          const c = hi <= a + eps ? hi : lo;
          const shift = stretchCoord(c, a, b, s, r.anchor) - c;
          if (shift) X.premultiply(tmp.makeTranslation(UNIT[k].x * shift, UNIT[k].y * shift, UNIT[k].z * shift));
        } else deform = r;
      }
      if (deform) this.deform(mesh, deform, pose(deform).stretch, A, refit);
      else if (this.deformed.has(mesh)) this.undeform(mesh);
      // mesh.matrix = P⁻¹ · X · P · L
      mesh.matrix.copy(P).invert().multiply(X).multiply(A);
      if (base) mesh.matrix.premultiply(tmp.makeTranslation(mesh.position.x - base.x, mesh.position.y - base.y, mesh.position.z - base.z));
      mesh.matrixWorldNeedsUpdate = true;
    }
    this.key = key;
    return key;
  }

  private deform(mesh: THREE.Mesh, r: Rig, s: number, A: THREE.Matrix4, refit: boolean) {
    const [a, b] = r.zone;
    const k = axisIndex(r.axis);
    const row = axisRow(A, k);
    const split = splitKey(row, a, b);
    let def = this.deformed.get(mesh);
    if (!def || def.split !== split) {
      // Our own copy (the file's geometry may be shared by several meshes), with the triangles
      // that cross the zone's ends cut there. Rebuilt only when the zone or the part's place changes.
      const original = def?.original ?? mesh.geometry;
      if (def) {
        def.geometry.disposeBoundsTree?.();
        def.geometry.dispose();
      }
      const cut = splitAtPlanes(original, row, a, b);
      const geometry = cut ? cut.geometry : original.clone();
      const pos = plainAttr(geometry, 'position')!;
      const nor = plainAttr(geometry, 'normal');
      // Indirect: ray hits keep the triangle numbers of the file (selections refer to them).
      if (original.boundsTree && geometry.computeBoundsTree) geometry.computeBoundsTree({ indirect: true });
      def = { original, geometry, rest: pos.array.slice() as Float32Array, restNormal: nor ? (nor.array.slice() as Float32Array) : null, key: '', split };
      originalGeometries.set(mesh, original);
      // Its bounds change as it stretches.
      mesh.frustumCulled = false;
      this.deformed.set(mesh, def);
    }
    mesh.geometry = def.geometry;
    const key = `${a},${b},${s},${r.anchor},${k}`;
    if (def.key !== key) {
      def.key = key;
      this.stretchVertices(def.geometry, def.rest, def.restNormal, A, k, a, b, s, r.anchor);
      if (refit) def.geometry.boundsTree?.refit();
    }
    // Overlays on it (Surfaces, material regions, the selection) stretch the same way.
    const M = new THREE.Matrix4();
    for (const c of mesh.children) {
      const o = c as THREE.Mesh;
      if (!o.isMesh || !o.userData.facecastOverlay) continue;
      const g = o.geometry;
      if (o.matrixAutoUpdate) o.updateMatrix();
      M.multiplyMatrices(A, o.matrix);
      const oRow = axisRow(M, k);
      const oSplit = splitKey(oRow, a, b);
      let rest = this.overlayRest.get(g);
      if (rest && rest.split !== oSplit) {
        this.restoreOverlay(g, rest);
        rest = undefined;
      }
      if (!rest) {
        // Overlays are ours: cut in place, so whoever owns one still disposes all of it.
        const cut = splitAtPlanes(g, oRow, a, b);
        if (cut) {
          for (const name of Object.keys(cut.geometry.attributes)) g.setAttribute(name, cut.geometry.getAttribute(name));
          g.setIndex(cut.geometry.getIndex());
          g.clearGroups();
          for (const grp of cut.geometry.groups) g.addGroup(grp.start, grp.count, grp.materialIndex);
        }
        const p = plainAttr(g, 'position');
        if (!p) continue;
        const n = g.getAttribute('normal') ? plainAttr(g, 'normal') : null;
        rest = { pos: p.array.slice() as Float32Array, normal: n ? (n.array.slice() as Float32Array) : null, key: '', split: oSplit };
        this.overlayRest.set(g, rest);
      }
      if (rest.key === key) continue;
      rest.key = key;
      this.stretchVertices(g, rest.pos, rest.normal, M, k, a, b, s, r.anchor);
    }
  }

  /**
   * v' = v + (f(c) − c)·d, where c is the vertex's coordinate along the axis in object space and
   * d the object axis in the geometry's space. Inside the zone the map is linear with Jacobian
   * J = I + (s − 1)·d·rᵀ (r: the axis row of A), so normals take J⁻ᵀ = I − ((s − 1)/s)·r·dᵀ.
   */
  private stretchVertices(g: THREE.BufferGeometry, rest: Float32Array, restNormal: Float32Array | null, A: THREE.Matrix4, k: number, a: number, b: number, s: number, anchor: Rig['anchor']) {
    const m = A.elements;
    // Row k of A (column-major elements).
    const r0 = m[k], r1 = m[4 + k], r2 = m[8 + k], r3 = m[12 + k];
    const inv = new THREE.Matrix3().setFromMatrix4(A).invert().elements;
    const d0 = inv[k * 3], d1 = inv[k * 3 + 1], d2 = inv[k * 3 + 2];
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const out = pos.array as Float32Array;
    const nAttr = restNormal ? (g.getAttribute('normal') as THREE.BufferAttribute) : null;
    const nOut = nAttr?.array as Float32Array | undefined;
    const f = (s - 1) / s;
    // stretchCoord, unrolled: a shift below the zone, a shift above it, linear about `p` inside.
    const m2 = (a + b) / 2;
    const p = anchor === 'start' ? a : anchor === 'end' ? b : m2;
    const below = stretchCoord(a - 1, a, b, s, anchor) - (a - 1);
    const above = stretchCoord(b + 1, a, b, s, anchor) - (b + 1);
    const g1 = s - 1;
    for (let i = 0; i < rest.length; i += 3) {
      const x = rest[i], y = rest[i + 1], z = rest[i + 2];
      const c = r0 * x + r1 * y + r2 * z + r3;
      const inside = c > a && c < b;
      const dc = c <= a ? below : c >= b ? above : g1 * (c - p);
      out[i] = x + dc * d0;
      out[i + 1] = y + dc * d1;
      out[i + 2] = z + dc * d2;
      if (nOut && restNormal) {
        const nx = restNormal[i], ny = restNormal[i + 1], nz = restNormal[i + 2];
        if (inside) {
          const dn = (d0 * nx + d1 * ny + d2 * nz) * f;
          const ox = nx - r0 * dn, oy = ny - r1 * dn, oz = nz - r2 * dn;
          const inv = 1 / (Math.sqrt(ox * ox + oy * oy + oz * oz) || 1);
          nOut[i] = ox * inv;
          nOut[i + 1] = oy * inv;
          nOut[i + 2] = oz * inv;
        } else {
          nOut[i] = nx;
          nOut[i + 1] = ny;
          nOut[i + 2] = nz;
        }
      }
    }
    pos.needsUpdate = true;
    if (nAttr) nAttr.needsUpdate = true;
  }

  /** Lets go of every mesh (before the models are replaced). */
  reset() {
    for (const [mesh, d] of this.driven) this.release(mesh, d);
    this.driven.clear();
    this.lastList = undefined;
    this.lastVersion = -1;
  }
}

/**
 * Bounds of a mesh (or some of its triangles) at rest, in its object root's space: as modelled,
 * whatever a rig does to it right now.
 */
export function restBounds(mesh: THREE.Mesh, root: THREE.Object3D, triangles?: number[], out = new THREE.Box3()): THREE.Box3 {
  const geometry = originalGeometries.get(mesh) ?? mesh.geometry;
  const A = relMatrix(mesh.parent, root).multiply(new THREE.Matrix4().compose(mesh.position, mesh.quaternion, mesh.scale));
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const v = new THREE.Vector3();
  if (!triangles) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    return out.union(new THREE.Box3().copy(geometry.boundingBox!).applyMatrix4(A));
  }
  for (const t of triangles) for (let c = 0; c < 3; c++) {
    const i = index ? index.getX(t * 3 + c) : t * 3 + c;
    if (i < pos.count) out.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(A));
  }
  return out;
}
