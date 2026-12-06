import * as THREE from 'three';
import type { SceneObject } from '../types';
import { buildTriangleGraph, type TriangleGraph } from '../core/meshGraph';
import { trackOr } from '../core/timeline';
import { ease } from '../core/easing';
import { collectMeshes } from './meshes';

/** Transform tracks of a scene object. */
export const OBJECT_TRACKS = ['px', 'py', 'pz', 'rx', 'ry', 'rz', 'scale', 'visible'] as const;

/**
 * The file's own material of a mesh that wears a part material (see PartMaterialDriver), so
 * it can be put back and disposed with the model.
 */
export const originalMaterials = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();

/** The file's own geometry of a mesh a stretch rig deformed a copy of (see RigDriver). */
export const originalGeometries = new WeakMap<THREE.Mesh, THREE.BufferGeometry>();

export function disposeObject3D(o: THREE.Object3D) {
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh) {
      if (m.geometry?.boundsTree) m.geometry.disposeBoundsTree?.();
      m.geometry?.dispose();
      originalGeometries.get(m)?.dispose();
      originalGeometries.delete(m);
      const own = originalMaterials.get(m);
      originalMaterials.delete(m);
      const mats = [...(Array.isArray(m.material) ? m.material : [m.material]), ...(own ? (Array.isArray(own) ? own : [own]) : [])];
      for (const mat of mats) {
        // Part materials are shared by several meshes and owned by their driver.
        if (!mat || mat.userData.facecastShared) continue;
        for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
        mat.dispose();
      }
    }
  });
}

/** Position/rotation/scale/visibility of an object at time t (tracks override the base values). */
export function objectTransformAt(o: SceneObject, t: number) {
  const tr = o.tracks ?? {};
  return {
    position: [trackOr(tr, 'px', t, o.position[0]), trackOr(tr, 'py', t, o.position[1]), trackOr(tr, 'pz', t, o.position[2])] as [number, number, number],
    rotation: [trackOr(tr, 'rx', t, o.rotation[0]), trackOr(tr, 'ry', t, o.rotation[1]), trackOr(tr, 'rz', t, o.rotation[2])] as [number, number, number],
    scale: Math.max(1e-4, trackOr(tr, 'scale', t, o.scale)),
    visible: trackOr(tr, 'visible', t, o.visible),
  };
}

const D2R = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);
const spinQ = new THREE.Quaternion();

/** An object's own turntable angle at time t, in degrees (0 without a spin). */
export function spinAt(o: SceneObject, t: number): number {
  const s = o.spin;
  if (!s || !s.revolutions) return 0;
  const span = s.end - s.start;
  const k = span <= 0 ? (t >= s.end ? 1 : 0) : Math.min(1, Math.max(0, (t - s.start) / span));
  return 360 * s.revolutions * ease(s.ease ?? 'linear', k);
}

/** Applies an object's transform at time t to its root node; returns a short key of the result. */
export function applyObjectTransform(root: THREE.Object3D, o: SceneObject, t: number): string {
  const x = objectTransformAt(o, t);
  root.position.set(...x.position);
  root.rotation.set(x.rotation[0] * D2R, x.rotation[1] * D2R, x.rotation[2] * D2R);
  const spin = spinAt(o, t);
  if (spin) root.quaternion.premultiply(spinQ.setFromAxisAngle(UP, spin * D2R));
  root.scale.setScalar(x.scale);
  root.visible = x.visible;
  return `${x.position.join(',')}|${x.rotation.join(',')}|${spin}|${x.scale}|${x.visible}`;
}

/**
 * One loaded 3D file in the scene.
 * root (object transform) → normalizer (fit radius 1, floor at y = 0) → up (axis fix) → model.
 */
export class ObjectEntry {
  root = new THREE.Group();
  normalizer = new THREE.Group();
  up = new THREE.Group();
  model: THREE.Object3D | null = null;
  meshes: THREE.Mesh[] = [];
  clips: THREE.AnimationClip[] = [];
  mixer: THREE.AnimationMixer | null = null;
  /** Height after normalisation (radius-1 units). */
  height = 1;
  /** Scene units per file unit when the object keeps its real size; null = fit to radius 1. */
  fixedScale: number | null = null;
  /** Bounding radius in the file's own units. */
  fileRadius = 1;
  /** Bounding box size in the file's own units (after the up axis). */
  fileSize: [number, number, number] = [0, 0, 0];
  sourceId = '';
  upAxis: 'y' | 'z' = 'y';
  graphs = new Map<number, TriangleGraph>();
  hidden = new Set<THREE.Mesh>();
  internalChecked = false;
  lastClip: string | null | undefined = undefined;
  lastClipTime = NaN;
  loadToken = 0;

  constructor(public id: string, name: string) {
    this.root.name = `facecast-object_${name}`;
    this.root.userData.objectId = id;
    this.root.add(this.normalizer);
    this.normalizer.add(this.up);
  }

  setModel(object: THREE.Object3D | null, clips: THREE.AnimationClip[], upAxis: 'y' | 'z') {
    if (this.model) {
      this.up.remove(this.model);
      disposeObject3D(this.model);
    }
    this.mixer?.stopAllAction();
    this.mixer = null;
    this.graphs.clear();
    this.hidden.clear();
    this.internalChecked = false;
    this.lastClip = undefined;
    this.model = object;
    this.clips = clips;
    this.meshes = [];
    if (object) {
      this.up.add(object);
      object.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.castShadow = true;
          m.receiveShadow = true;
          m.frustumCulled = !(m as THREE.SkinnedMesh).isSkinnedMesh;
        }
      });
      this.meshes = collectMeshes(object);
      if (clips.length) this.mixer = new THREE.AnimationMixer(object);
      else {
        // Static models don't need their local matrices recomposed every frame.
        object.traverse((o) => {
          o.updateMatrix();
          o.matrixAutoUpdate = false;
        });
      }
    }
    this.setUpAxis(upAxis);
  }

  setUpAxis(upAxis: 'y' | 'z') {
    this.upAxis = upAxis;
    this.up.rotation.set(upAxis === 'z' ? -Math.PI / 2 : 0, 0, 0);
    this.normalize();
  }

  /** Scales and centres the model to radius 1, standing on y = 0 of its root. */
  normalize() {
    this.normalizer.position.set(0, 0, 0);
    this.normalizer.scale.setScalar(1);
    if (!this.model) return;
    // Measure in the root's local space (independent of the object transform and turntable).
    this.normalizer.updateMatrix();
    this.up.updateMatrix();
    this.root.updateWorldMatrix(true, true);
    const inv = new THREE.Matrix4().copy(this.root.matrixWorld).invert();
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    this.model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry) return;
      m.geometry.computeBoundingBox();
      box.union(tmp.copy(m.geometry.boundingBox!).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld)));
    });
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    this.fileRadius = sphere.radius;
    this.fileSize = box.getSize(new THREE.Vector3()).toArray() as [number, number, number];
    const s = this.fixedScale ?? 1 / Math.max(1e-9, sphere.radius);
    const c = box.getCenter(new THREE.Vector3());
    this.normalizer.scale.setScalar(s);
    this.normalizer.position.set(-c.x * s, -box.min.y * s, -c.z * s);
    this.height = (box.max.y - box.min.y) * s;
    this.root.updateWorldMatrix(false, true);
  }

  /** Real size (scene units per file unit) or null to fit radius 1; re-fits when it changes. */
  setFixedScale(v: number | null): boolean {
    if (v === this.fixedScale) return false;
    this.fixedScale = v;
    this.normalize();
    return true;
  }

  graph(meshKey: number): TriangleGraph | null {
    const mesh = this.meshes[meshKey];
    if (!mesh) return null;
    let g = this.graphs.get(meshKey);
    if (!g) {
      // The file's geometry, also while a rig stretches the mesh (selections refer to it).
      const geo = (originalGeometries.get(mesh) ?? mesh.geometry) as THREE.BufferGeometry;
      const pos = geo.getAttribute('position');
      const positions =
        pos.array instanceof Float32Array && pos.itemSize === 3 && !(pos as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
          ? pos.array
          : Float32Array.from({ length: pos.count * 3 }, (_, i) => pos.getComponent(Math.floor(i / 3), i % 3));
      g = buildTriangleGraph(positions, geo.getIndex()?.array ?? null);
      this.graphs.set(meshKey, g);
    }
    return g;
  }

  dispose() {
    this.root.parent?.remove(this.root);
    if (this.model) disposeObject3D(this.model);
    this.model = null;
    this.meshes = [];
  }
}
