/**
 * Projects from before part materials could keep the file's material carried their look changes
 * on each object (`objects[].materials`: by mesh or material name). They become part materials
 * with `fromFile`, which do the same: a copy of the part's own material with only the given
 * values changed. Needs the loaded meshes (names are resolved to parts).
 */
import * as THREE from 'three';
import type { Doc, MaterialValueKey, PartMaterial } from '../types';
import { DEFAULT_PART_MATERIAL } from '../core/materials';
import { originalMaterials } from './sceneObject';
import type { Engine } from './engine';

const norm = (s: string) => s.trim().toLowerCase();

/** The file material names of a mesh (before any part material). */
export function fileMaterialNames(mesh: THREE.Mesh): string[] {
  const m = originalMaterials.get(mesh) ?? mesh.material;
  return (Array.isArray(m) ? m : [m]).map((x) => x?.name ?? '').filter(Boolean);
}

const memo = new WeakMap<Doc['objects'], { version: number; out: PartMaterial[] }>();

/** Part materials equivalent to the objects' old look changes; [] when there are none. */
export function legacyMaterials(doc: Doc, engine: Engine): PartMaterial[] {
  const objects = doc.objects ?? [];
  if (!objects.some((o) => o.materials && Object.keys(o.materials).length)) return [];
  const hit = memo.get(objects);
  if (hit && hit.version === engine.modelVersion) return hit.out;
  const out: PartMaterial[] = [];
  const names = new Set((doc.materials ?? []).map((m) => norm(m.name)));
  for (const o of objects) {
    const e = engine.objects.get(o.id);
    if (!o.materials || !e?.model) continue;
    // Material names first, mesh names after: a later material wins, as mesh names did.
    const entries = Object.entries(o.materials).sort(([a], [b]) => {
      const isMesh = (k: string) => e.meshes.some((m) => norm(m.name || '') === norm(k));
      return Number(isMesh(a)) - Number(isMesh(b));
    });
    for (const [key, ov] of entries) {
      const parts = e.meshes.flatMap((mesh, i) => (norm(mesh.name || '') === norm(key) || fileMaterialNames(mesh).some((n) => norm(n) === norm(key)) ? [{ object: o.id, meshKey: i }] : []));
      if (!parts.length) continue;
      let name = key;
      for (let n = 2; names.has(norm(name)); n++) name = `${key} ${n}`;
      names.add(norm(name));
      const changes = (['color', 'metalness', 'roughness', 'opacity'] as MaterialValueKey[]).filter((k) => ov[k as keyof typeof ov] !== undefined);
      out.push({
        id: `legacy-${o.id}-${key}`,
        name,
        parts,
        ...DEFAULT_PART_MATERIAL,
        ...(ov.color ? { color: ov.color } : {}),
        ...(ov.metalness !== undefined ? { metalness: ov.metalness } : {}),
        ...(ov.roughness !== undefined ? { roughness: ov.roughness } : {}),
        ...(ov.opacity !== undefined ? { opacity: ov.opacity } : {}),
        fromFile: true,
        changes,
        ...(ov.emissive ? { emissive: ov.emissive, emissiveIntensity: ov.emissiveIntensity ?? 1 } : {}),
        tracks: {},
      });
    }
  }
  memo.set(objects, { version: engine.modelVersion, out });
  return out;
}

/** The document with old look changes turned into part materials (unchanged when there are none). */
export function withoutLegacyMaterials(doc: Doc, engine: Engine): Doc {
  const legacy = legacyMaterials(doc, engine);
  if (!doc.objects.some((o) => o.materials)) return doc;
  // Only once every object with look changes has loaded.
  if (doc.objects.some((o) => o.materials && !engine.objects.get(o.id)?.model)) return doc;
  return {
    ...doc,
    objects: doc.objects.map((o) => {
      if (!o.materials) return o;
      const { materials: _old, ...rest } = o;
      void _old;
      return rest;
    }),
    materials: [...legacy, ...(doc.materials ?? [])],
  };
}
