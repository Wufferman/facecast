import * as THREE from 'three';
import type { MaterialOverride } from '../types';

type Mat = THREE.Material | THREE.Material[];
const key = (s: string) => s.trim().toLowerCase();

/**
 * An object's material overrides (SceneObject.materials): each matching mesh gets a copy of
 * its material with the given colour, roughness and so on; the file's own materials are kept
 * so a removed override restores them exactly. Exports and viewers see the copies.
 */
export class MaterialLooks {
  private originals = new Map<THREE.Mesh, Mat>();
  private copies: THREE.Material[] = [];
  private applied = '';

  /** Applies overrides to these meshes; cheap when nothing changed. */
  apply(meshes: THREE.Mesh[], overrides: Record<string, MaterialOverride> | undefined) {
    const sig = overrides && Object.keys(overrides).length ? JSON.stringify(overrides) : '';
    const id = `${sig}|${meshes.map((m) => m.id).join(',')}`;
    if (id === this.applied) return;
    this.restore();
    this.applied = id;
    if (!sig) return;
    const byName = new Map(Object.entries(overrides!).map(([k, v]) => [key(k), v]));
    for (const mesh of meshes) {
      const forMesh = byName.get(key(mesh.name || ''));
      const one = (m: THREE.Material) => {
        const o = forMesh ?? byName.get(key(m.name || ''));
        return o ? this.copy(m, o) : m;
      };
      const orig = mesh.material;
      const next = Array.isArray(orig) ? orig.map(one) : one(orig);
      if (Array.isArray(next) ? next.some((m, i) => m !== (orig as THREE.Material[])[i]) : next !== orig) {
        this.originals.set(mesh, orig);
        mesh.material = next;
      }
    }
  }

  /** Puts the file's materials back and frees the copies. */
  restore() {
    for (const [mesh, m] of this.originals) mesh.material = m;
    this.originals.clear();
    for (const c of this.copies) c.dispose();
    this.copies = [];
    this.applied = '';
  }

  /** Override names that match no mesh and no material of these meshes. */
  static unmatched(meshes: THREE.Mesh[], overrides: Record<string, MaterialOverride> | undefined, originals?: MaterialLooks): string[] {
    if (!overrides) return [];
    const names = new Set<string>();
    for (const mesh of meshes) {
      names.add(key(mesh.name || ''));
      const m = originals?.originals.get(mesh) ?? mesh.material;
      for (const x of Array.isArray(m) ? m : [m]) if (x?.name) names.add(key(x.name));
    }
    return Object.keys(overrides).filter((k) => !names.has(key(k)));
  }

  private copy(m: THREE.Material, o: MaterialOverride): THREE.Material {
    const c = m.clone() as THREE.MeshStandardMaterial;
    if (o.color && c.color) c.color.set(o.color);
    if (o.roughness !== undefined && 'roughness' in c) c.roughness = o.roughness;
    if (o.metalness !== undefined && 'metalness' in c) c.metalness = o.metalness;
    if (o.emissive && c.emissive) {
      c.emissive.set(o.emissive);
      if (o.emissiveIntensity === undefined && 'emissiveIntensity' in c) c.emissiveIntensity = Math.max(1, c.emissiveIntensity);
    }
    if (o.emissiveIntensity !== undefined && 'emissiveIntensity' in c) c.emissiveIntensity = o.emissiveIntensity;
    if (o.opacity !== undefined) {
      c.opacity = o.opacity;
      c.transparent = o.opacity < 1 || m.transparent;
      // A see-through part shouldn't hide what is behind it.
      c.depthWrite = o.opacity >= 0.99 ? m.depthWrite : false;
    }
    c.needsUpdate = true;
    this.copies.push(c);
    return c;
  }
}
