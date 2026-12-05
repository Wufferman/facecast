import * as THREE from 'three';
import { isFontAsset } from '../content/fonts';
import type { Engine } from './engine';
import type { Doc, MaterialPart, SurfacePart } from '../types';
import { originalMaterials } from './sceneObject';
import { restBounds } from './rigDriver';
import { facingVector, type ApplyContext, type Facing, type MeshInfo, type ModelInfo, type SetupTarget } from '../core/setup';

const FACINGS: [Facing, THREE.Vector3][] = [
  ['front', new THREE.Vector3(0, 0, 1)],
  ['back', new THREE.Vector3(0, 0, -1)],
  ['left', new THREE.Vector3(-1, 0, 0)],
  ['right', new THREE.Vector3(1, 0, 0)],
  ['top', new THREE.Vector3(0, 1, 0)],
  ['bottom', new THREE.Vector3(0, -1, 0)],
];

/**
 * Unique, human-readable mesh names aligned with engine.meshes (duplicates get " #2", " #3"…).
 * With several objects they read "Object › Mesh".
 */
export function meshNames(engine: Engine): string[] {
  const count = new Map<string, number>();
  const multi = engine.objects.size > 1;
  return engine.meshes.map((m, i) => {
    const ref = engine.meshRefs[i];
    const local = (m.name || `Mesh ${ref.meshKey}`).trim();
    const base = multi ? `${engine.objectName(ref.object)} › ${local}` : local;
    const n = (count.get(base) ?? 0) + 1;
    count.set(base, n);
    return n === 1 ? base : `${base} #${n}`;
  });
}

/** Runs fn with the turntable at rest so positions and directions are in model orientation. */
function atRest<T>(engine: Engine, fn: () => T): T {
  const rot = engine.pivot.rotation.y;
  engine.pivot.rotation.y = 0;
  engine.pivot.updateMatrixWorld(true);
  try {
    return fn();
  } finally {
    engine.pivot.rotation.y = rot;
    engine.pivot.updateMatrixWorld(true);
  }
}

/** World-space unit normal and area of every triangle of a mesh. */
function triangleNormals(mesh: THREE.Mesh, each: (tri: number, n: THREE.Vector3, area: number) => void) {
  const g = mesh.geometry as THREE.BufferGeometry;
  const pos = g.getAttribute('position');
  const index = g.getIndex();
  const count = (index ? index.count : pos.count) / 3;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  const m = mesh.matrixWorld;
  for (let t = 0; t < count; t++) {
    const ia = index ? index.getX(t * 3) : t * 3;
    const ib = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const ic = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    a.fromBufferAttribute(pos, ia).applyMatrix4(m);
    b.fromBufferAttribute(pos, ib).applyMatrix4(m);
    c.fromBufferAttribute(pos, ic).applyMatrix4(m);
    n.subVectors(b, a).cross(c.sub(a));
    const len = n.length();
    if (len > 0) each(t, n.divideScalar(len), len / 2);
  }
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The colour a mesh has in its 3D file (before any part material), as hex. */
export function fileColor(mesh: THREE.Mesh): string | undefined {
  const own = originalMaterials.get(mesh) ?? mesh.material;
  const mat = (Array.isArray(own) ? own[0] : own) as THREE.MeshStandardMaterial | undefined;
  return mat?.color ? `#${mat.color.getHexString()}` : undefined;
}

export function modelInfo(engine: Engine, doc: Doc): ModelInfo {
  const names = meshNames(engine);
  // File colours only say something when parts differ in colour (CAD exports).
  const colors = engine.meshes.map(fileColor);
  const showColors = new Set(colors).size > 1;
  // The part material on each mesh (a later entry wins, as in the viewport).
  const materialOf = new Map<string, string>();
  for (const m of doc.materials ?? []) for (const p of m.parts) materialOf.set(`${p.object ?? engine.main?.id}|${p.meshKey}`, p.triangles ? `${m.name} (faces)` : m.name);
  const meshes: MeshInfo[] = atRest(engine, () =>
    engine.meshes.map((mesh, i) => {
      const box = new THREE.Box3().setFromObject(mesh, true);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const area: Partial<Record<Facing, number>> = {};
      let total = 0;
      // Large meshes: sample up to ~20k triangles for the facing summary.
      const g = mesh.geometry as THREE.BufferGeometry;
      const tris = (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
      const stride = Math.max(1, Math.floor(tris / 20000));
      triangleNormals(mesh, (t, n, a) => {
        if (t % stride) return;
        let best: Facing = 'front';
        let bestDot = -2;
        for (const [f, d] of FACINGS) {
          const dot = n.dot(d);
          if (dot > bestDot) {
            bestDot = dot;
            best = f;
          }
        }
        area[best] = (area[best] ?? 0) + a;
        total += a;
      });
      // Shares of the area by direction, largest first, to two decimals; slivers under 1 % are
      // left out. Coordinates to 3 decimals (about 1/1000 of the model): full float precision
      // only cost the agent tokens.
      const facing: Partial<Record<Facing, number>> = {};
      for (const [k, v] of (Object.entries(area) as [Facing, number][]).sort((a, b) => b[1] - a[1])) {
        const share = Math.round((v / (total || 1)) * 100) / 100;
        if (share >= 0.01) facing[k] = share;
      }
      return {
        name: names[i],
        triangles: tris,
        center: [r3(center.x), r3(center.y), r3(center.z)] as [number, number, number],
        size: [r3(size.x), r3(size.y), r3(size.z)] as [number, number, number],
        facing,
        internal: engine.hiddenMeshes.has(mesh) || undefined,
        ...(showColors && colors[i] ? { color: colors[i] } : {}),
        ...(materialOf.has(`${engine.meshRefs[i].object}|${engine.meshRefs[i].meshKey}`) ? { material: materialOf.get(`${engine.meshRefs[i].object}|${engine.meshRefs[i].meshKey}`) } : {}),
      };
    }),
  );
  const assets = doc.assets
    .filter((a) => /^(image|video)\//.test(a.mime) || a.name.toLowerCase().endsWith('.json') || isFontAsset(a))
    .map((a) => ({ name: a.name, kind: isFontAsset(a) ? 'font' : a.mime === 'image/gif' ? 'gif' : a.mime.startsWith('video/') ? 'video' : a.mime.startsWith('image/') ? 'image' : 'lottie' }));
  const label = (o: Doc['objects'][number]) => (o.source.kind === 'sample' ? `${o.name} (sample "${o.source.id}")` : `${o.name} (${o.source.name})`);
  const modelName = doc.objects.length ? doc.objects.map(label).join(', ') : 'none';
  const surfaces = doc.surfaces.map((s) => ({ name: s.name, aspect: r3(engine.surfaceVisual(s.id)?.aspect ?? 1) }));
  const objects = doc.objects.map((o) => ({ name: o.name, file: o.source.kind === 'sample' ? `sample ${o.source.id}` : o.source.name, parent: doc.objects.find((p) => p.id === o.parent)?.name ?? null }));
  const soundtrack = doc.audio ? { name: doc.audio.name, duration: doc.audio.duration, offset: doc.audio.offset } : null;
  return { name: modelName, meshes, surfaces, objects, clips: engine.clipNames, assets, soundtrack };
}

/** Resolves { mesh, facing, tolerance } to triangles of the loaded model. */
export function targetResolver(engine: Engine): ApplyContext {
  const names = meshNames(engine);
  return {
    measure(parts: MaterialPart[]) {
      const box = new THREE.Box3();
      for (const p of parts) {
        const mesh = engine.meshOf(p);
        const root = engine.entryOf(p)?.root;
        if (mesh && root) restBounds(mesh, root, p.triangles, box);
      }
      return box.isEmpty() ? null : { min: box.min.toArray() as [number, number, number], max: box.max.toArray() as [number, number, number] };
    },
    resolveColor(color: string, object?: string): MaterialPart[] | string {
      const want = color.toLowerCase();
      const obj = object?.trim().toLowerCase();
      const out: MaterialPart[] = [];
      engine.meshes.forEach((m, i) => {
        const ref = engine.meshRefs[i];
        if (obj && engine.objectName(ref.object).toLowerCase() !== obj) return;
        if (fileColor(m) === want) out.push({ object: ref.object, meshKey: ref.meshKey });
      });
      if (out.length) return out;
      const all = [...new Set(engine.meshes.map(fileColor).filter(Boolean))];
      return `no part has the colour ${color} in the file. Colours: ${all.slice(0, 20).join(', ')}${all.length > 20 ? '…' : ''}`;
    },
    resolveTarget(target: Exclude<SetupTarget, 'existing'>): SurfacePart[] | string {
      const wanted = String(target.mesh ?? '').trim().toLowerCase();
      const objectName = (target as { object?: string }).object?.trim().toLowerCase();
      // Match "Object › Mesh", or the plain mesh name (optionally limited to `object`).
      let index = names.findIndex((n) => n.toLowerCase() === wanted);
      if (index < 0) {
        const candidates = engine.meshes
          .map((m, i) => ({ i, ref: engine.meshRefs[i], name: (m.name || `Mesh ${engine.meshRefs[i].meshKey}`).trim().toLowerCase() }))
          .filter((c) => c.name === wanted && (!objectName || engine.objectName(c.ref.object).toLowerCase() === objectName));
        if (candidates.length > 1) return `"${target.mesh}" exists in several objects; add "object": one of ${[...new Set(candidates.map((c) => engine.objectName(c.ref.object)))].join(', ')}.`;
        index = candidates[0]?.i ?? -1;
      }
      if (index < 0) return `there is no mesh named "${target.mesh}". Available: ${names.slice(0, 30).join(', ')}${names.length > 30 ? '…' : ''}.`;
      const mesh = engine.meshes[index];
      const ref = engine.meshRefs[index];
      const meshKey = ref.meshKey;
      if (!target.facing) {
        const g = mesh.geometry as THREE.BufferGeometry;
        const tris = (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
        return [{ object: ref.object, meshKey, triangles: Array.from({ length: tris }, (_, i) => i) }];
      }
      let dirArr: [number, number, number];
      try {
        dirArr = facingVector(target.facing);
      } catch {
        return `unknown facing ${JSON.stringify(target.facing)}.`;
      }
      if (!dirArr) return `unknown facing ${JSON.stringify(target.facing)}.`;
      const dir = new THREE.Vector3(...dirArr).normalize();
      const cos = Math.cos((Math.min(89, Math.max(1, target.tolerance ?? 25)) * Math.PI) / 180);
      const triangles: number[] = [];
      atRest(engine, () => triangleNormals(mesh, (t, n) => n.dot(dir) >= cos && triangles.push(t)));
      if (!triangles.length) return `no faces of "${names[index]}" point ${typeof target.facing === 'string' ? target.facing : JSON.stringify(target.facing)} (within ${target.tolerance ?? 25}°).`;
      return [{ object: ref.object, meshKey, triangles }];
    },
  };
}
