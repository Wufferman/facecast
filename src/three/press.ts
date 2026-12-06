import * as THREE from 'three';
import type { Surface } from '../types';
import { trackOr } from '../core/timeline';

/** Default press travel in % of the model radius (the model is normalised to radius 1). */
export const DEFAULT_PRESS_DEPTH = 1.2;

const normalCache = new WeakMap<THREE.BufferGeometry, THREE.Vector3>();

/** Area-weighted average normal of a geometry, in its local space. */
function averageNormal(g: THREE.BufferGeometry): THREE.Vector3 {
  let n = normalCache.get(g);
  if (n) return n;
  const pos = g.getAttribute('position');
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  n = new THREE.Vector3();
  for (let i = 0; i + 2 < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    n.add(new THREE.Vector3().subVectors(b, a).cross(c.sub(a)));
  }
  if (n.lengthSq() === 0) n.set(0, 0, 1);
  n.normalize();
  normalCache.set(g, n);
  return n;
}

/**
 * Physical button presses: a Surface's "press" track (0 = up, 1 = fully pressed)
 * pushes the mesh(es) it sits on into the model along the Surface's normal by
 * `pressDepth` % of the model radius. Overlays are children of those meshes, so
 * content moves with the button.
 */
export class PressDriver {
  private base = new Map<THREE.Object3D, THREE.Vector3>();
  /** Changes whenever any press offset changes (for shadow updates). */
  key = '';

  apply(entries: { surface: Surface; overlays: THREE.Mesh[] }[], t: number, worldScale = 1) {
    const offsets = new Map<THREE.Object3D, THREE.Vector3>();
    let key = '';
    for (const { surface, overlays } of entries) {
      const keys = surface.tracks.press;
      if (!keys?.length) continue;
      const v = Math.min(1, Math.max(0, Number(trackOr(surface.tracks, 'press', t, 0))));
      key += `${surface.id}:${v.toFixed(4)};`;
      const depth = ((surface.pressDepth ?? DEFAULT_PRESS_DEPTH) / 100) * worldScale * v;
      for (const o of overlays) {
        const mesh = o.parent;
        if (!mesh?.parent) continue;
        if (!this.base.has(mesh)) this.base.set(mesh, mesh.position.clone());
        if (depth === 0) continue;
        // World push direction (into the model), converted to the mesh's parent space.
        o.updateWorldMatrix(true, false);
        const nWorld = averageNormal(o.geometry).clone().transformDirection(o.matrixWorld).multiplyScalar(-depth);
        const parent = mesh.parent;
        parent.updateWorldMatrix(true, false);
        const origin = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld);
        const local = parent.worldToLocal(origin.clone().add(nWorld)).sub(parent.worldToLocal(origin.clone()));
        const cur = offsets.get(mesh);
        if (!cur || local.lengthSq() > cur.lengthSq()) offsets.set(mesh, local);
      }
    }
    // Apply (and release meshes that are no longer pressed).
    for (const [mesh, base] of this.base) {
      const off = offsets.get(mesh);
      const next = off ? base.clone().add(off) : base;
      if (!mesh.position.equals(next)) {
        mesh.position.copy(next);
        mesh.updateMatrix();
        mesh.matrixWorldNeedsUpdate = true;
      }
    }
    this.key = key;
  }

  /** Where a mesh sits unpressed (undefined when no press ever moved it). */
  baseOf(mesh: THREE.Object3D): THREE.Vector3 | undefined {
    return this.base.get(mesh);
  }

  /** Puts every pressed mesh back (e.g. before the model is replaced). */
  reset() {
    for (const [mesh, base] of this.base) {
      mesh.position.copy(base);
      mesh.updateMatrix();
    }
    this.base.clear();
    this.key = '';
  }
}
