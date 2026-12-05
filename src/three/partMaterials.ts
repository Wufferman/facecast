import * as THREE from 'three';
import type { MaterialPart, PartMaterial } from '../types';
import { isAnimated, materialAt } from '../core/materials';
import { buildHighlightGeometry } from './overlay';
import { originalMaterials } from './sceneObject';

interface Entry {
  /** On whole meshes. */
  mat: THREE.MeshPhysicalMaterial;
  /** On face regions: the same values, pulled forward in depth over the original faces. */
  regionMat: THREE.MeshPhysicalMaterial | null;
  key: string;
  animated: boolean;
}

interface Region {
  key: string;
  mesh: THREE.Mesh;
  overlay: THREE.Mesh;
}

const shared = (m: THREE.MeshPhysicalMaterial) => {
  // Several meshes use it: disposing one object must not dispose it (see disposeObject3D).
  m.userData.facecastShared = true;
  return m;
};

const triKey = (t: number[]) => {
  let h = 2166136261;
  for (const x of t) h = Math.imul(h ^ x, 16777619);
  return `${t.length}:${h >>> 0}`;
};

/** Lowest opacity a material reaches (keys included): below 1 it must draw as transparent. */
function minOpacity(m: PartMaterial): number {
  let o = m.opacity;
  for (const k of m.tracks.opacity ?? []) if (typeof k.v === 'number') o = Math.min(o, k.v);
  return o;
}

/**
 * Puts the project's part materials on the model. Whole meshes get one shared material per
 * entry instead of their own (no extra draw calls, often fewer shader programs); face regions
 * get an overlay of just those triangles, like Surfaces. Work happens only when the list or
 * the loaded meshes change; per frame only keyframed materials have values set.
 */
export class PartMaterialDriver {
  private entries = new Map<string, Entry>();
  /** Meshes wearing a part material, and which. */
  private assigned = new Map<THREE.Mesh, string>();
  private regions = new Map<string, Region>();
  private lastList: PartMaterial[] | undefined = undefined;
  private lastVersion = -1;
  private animatedList: PartMaterial[] = [];
  /** Called before overlays are built from mesh geometry (puts stretched meshes at rest). */
  beforeBuild: (() => void) | null = null;

  /** Makes the meshes match the list. Returns true when it did any work. */
  sync(list: PartMaterial[] | undefined, modelVersion: number, meshOf: (p: MaterialPart) => THREE.Mesh | undefined, meshes: () => THREE.Mesh[]): boolean {
    if (list === this.lastList && modelVersion === this.lastVersion) return false;
    const alive = new Set(meshes());
    const modelChanged = modelVersion !== this.lastVersion;
    this.lastList = list;
    this.lastVersion = modelVersion;
    const materials = list ?? [];

    // Meshes of replaced files are gone (and disposed with their originals): forget them.
    if (modelChanged) {
      for (const mesh of [...this.assigned.keys()]) if (!alive.has(mesh)) this.assigned.delete(mesh);
      for (const [k, r] of this.regions) {
        if (alive.has(r.mesh)) continue;
        r.overlay.parent?.remove(r.overlay);
        r.overlay.geometry.dispose();
        this.regions.delete(k);
      }
    }

    // Materials: create, update, drop.
    const seen = new Set<string>();
    for (const m of materials) {
      seen.add(m.id);
      let e = this.entries.get(m.id);
      if (!e) {
        e = { mat: shared(new THREE.MeshPhysicalMaterial()), regionMat: null, key: '', animated: false };
        this.entries.set(m.id, e);
      }
      const key = JSON.stringify([m.name, m.color, m.metalness, m.roughness, m.clearcoat, m.transmission, m.opacity, m.tracks]);
      if (key !== e.key) {
        e.key = key;
        e.animated = isAnimated(m);
        for (const mat of [e.mat, e.regionMat]) if (mat) this.setValues(mat, m);
      }
    }
    for (const [id, e] of this.entries) {
      if (seen.has(id)) continue;
      e.mat.dispose();
      e.regionMat?.dispose();
      this.entries.delete(id);
    }
    this.animatedList = materials.filter((m) => this.entries.get(m.id)?.animated);

    // Whole meshes (a later entry wins over an earlier one for the same mesh).
    const want = new Map<THREE.Mesh, string>();
    const wantRegions = new Map<string, { mesh: THREE.Mesh; triangles: number[]; id: string; name: string }>();
    for (const m of materials) {
      for (const p of m.parts) {
        const mesh = meshOf(p);
        if (!mesh || !alive.has(mesh)) continue;
        if (!p.triangles) want.set(mesh, m.id);
        else if (p.triangles.length) wantRegions.set(`${m.id}|${p.object ?? ''}|${p.meshKey}|${triKey(p.triangles)}`, { mesh, triangles: p.triangles, id: m.id, name: m.name });
      }
    }
    for (const [mesh] of this.assigned) {
      if (want.has(mesh)) continue;
      const orig = originalMaterials.get(mesh);
      if (orig) mesh.material = orig;
      originalMaterials.delete(mesh);
      delete mesh.userData.partMaterial;
      this.assigned.delete(mesh);
    }
    for (const [mesh, id] of want) {
      const e = this.entries.get(id)!;
      if (!originalMaterials.has(mesh)) {
        originalMaterials.set(mesh, mesh.material);
        // Thin shells modelled with one side keep showing from behind.
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        if (e.mat.side !== THREE.DoubleSide && mats.some((x) => x?.side === THREE.DoubleSide)) {
          e.mat.side = THREE.DoubleSide;
          e.mat.needsUpdate = true;
        }
      }
      if (mesh.material !== e.mat || this.assigned.get(mesh) !== id) {
        mesh.material = e.mat;
        // Kept in exported files (glTF extras) so players can animate it.
        mesh.userData.partMaterial = id;
        this.assigned.set(mesh, id);
      }
    }

    // Face regions: overlays rebuilt only when their faces change.
    for (const [k, r] of this.regions) {
      if (wantRegions.has(k)) continue;
      r.overlay.parent?.remove(r.overlay);
      r.overlay.geometry.dispose();
      this.regions.delete(k);
    }
    for (const [k, w] of wantRegions) {
      const e = this.entries.get(w.id)!;
      if (!e.regionMat) {
        e.regionMat = shared(new THREE.MeshPhysicalMaterial({ polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
        this.setValues(e.regionMat, materials.find((m) => m.id === w.id)!);
      }
      const existing = this.regions.get(k);
      if (existing) {
        existing.overlay.name = `facecast-material_${w.name}`;
        continue;
      }
      this.beforeBuild?.();
      const overlay = new THREE.Mesh(buildHighlightGeometry(w.mesh, w.triangles, 1), e.regionMat);
      overlay.name = `facecast-material_${w.name}`;
      overlay.userData.facecastOverlay = true;
      overlay.userData.partMaterial = w.id;
      overlay.raycast = () => undefined;
      overlay.castShadow = false;
      overlay.receiveShadow = true;
      overlay.renderOrder = 1;
      w.mesh.add(overlay);
      this.regions.set(k, { key: k, mesh: w.mesh, overlay });
    }
    return true;
  }

  /** Puts overridden meshes back on their part material (after code that swapped materials briefly). */
  reassert() {
    for (const [mesh, id] of this.assigned) {
      const e = this.entries.get(id);
      if (e && mesh.material !== e.mat) mesh.material = e.mat;
    }
  }

  /** True when some material is keyframed (applyTime then has work to do). */
  get animated(): boolean {
    return this.animatedList.length > 0;
  }

  /** Keyframed values at time t. Returns a key of the values, to notice change. */
  applyTime(t: number): string {
    let key = '';
    for (const m of this.animatedList) {
      const e = this.entries.get(m.id);
      if (!e) continue;
      const v = materialAt(m, t);
      for (const mat of [e.mat, e.regionMat]) {
        if (!mat) continue;
        mat.color.set(v.color);
        mat.metalness = v.metalness;
        mat.roughness = v.roughness;
        mat.opacity = v.opacity;
      }
      key += `${v.color}${v.metalness}${v.roughness}${v.opacity};`;
    }
    return key;
  }

  private setValues(mat: THREE.MeshPhysicalMaterial, m: PartMaterial) {
    mat.name = m.name;
    mat.color.set(m.color);
    mat.metalness = m.metalness;
    mat.roughness = m.roughness;
    mat.clearcoat = m.clearcoat;
    mat.clearcoatRoughness = 0.08;
    mat.transmission = m.transmission;
    mat.opacity = m.opacity;
    // Switching these changes the shader: only when they really change.
    const transparent = minOpacity(m) < 1;
    if (mat.transparent !== transparent) {
      mat.transparent = transparent;
      mat.needsUpdate = true;
    }
  }

  dispose() {
    for (const [mesh] of this.assigned) {
      const orig = originalMaterials.get(mesh);
      if (orig) mesh.material = orig;
      originalMaterials.delete(mesh);
    }
    this.assigned.clear();
    for (const r of this.regions.values()) {
      r.overlay.parent?.remove(r.overlay);
      r.overlay.geometry.dispose();
    }
    this.regions.clear();
    for (const e of this.entries.values()) {
      e.mat.dispose();
      e.regionMat?.dispose();
    }
    this.entries.clear();
    this.lastList = undefined;
  }
}
