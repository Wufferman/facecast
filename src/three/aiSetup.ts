import * as THREE from 'three';
import { fileMaterialNames } from './legacyMaterials';
import { CoverTest, canvasCoverage, lattice } from './coverage';
import { buildSurfaceGeometry } from './overlay';
import { isFontAsset } from '../content/fonts';
import type { Engine } from './engine';
import type { Doc, MaterialPart, SurfacePart, UVSettings } from '../types';
import { UNIT_MM } from '../types';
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

/** A mesh's material as the file names it, with its base colour ("pcb_green #2e7d32"), before any part material. */
function materialLabel(mesh: THREE.Mesh): string | undefined {
  const m = originalMaterials.get(mesh) ?? mesh.material;
  const list = Array.isArray(m) ? m : [m];
  const out = list.map((x) => {
    const c = (x as THREE.MeshStandardMaterial).color;
    return [x.name, c ? `#${c.getHexString(THREE.SRGBColorSpace)}` : ''].filter(Boolean).join(' ');
  });
  const s = [...new Set(out.filter(Boolean))].join(', ');
  return s || undefined;
}

/** The colour a mesh has in its 3D file (before any part material), as hex. */
export function fileColor(mesh: THREE.Mesh): string | undefined {
  const own = originalMaterials.get(mesh) ?? mesh.material;
  const mat = (Array.isArray(own) ? own[0] : own) as THREE.MeshStandardMaterial | undefined;
  return mat?.color ? `#${mat.color.getHexString()}` : undefined;
}

export function modelInfo(engine: Engine, doc: Doc): ModelInfo {
  const names = meshNames(engine);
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
        fileMaterial: materialLabel(mesh),
        ...(materialOf.has(`${engine.meshRefs[i].object}|${engine.meshRefs[i].meshKey}`) ? { material: materialOf.get(`${engine.meshRefs[i].object}|${engine.meshRefs[i].meshKey}`) } : {}),
      };
    }),
  );
  const assets = doc.assets
    .filter((a) => /^(image|video)\//.test(a.mime) || a.name.toLowerCase().endsWith('.json') || isFontAsset(a))
    .map((a) => ({ name: a.name, kind: isFontAsset(a) ? 'font' : a.mime === 'image/gif' ? 'gif' : a.mime.startsWith('video/') ? 'video' : a.mime.startsWith('image/') ? 'image' : 'lottie' }));
  const label = (o: Doc['objects'][number]) => (o.source.kind === 'sample' ? `${o.name} (sample "${o.source.id}")` : o.source.kind === 'group' ? `${o.name} (group)` : `${o.name} (${o.source.name})`);
  const modelName = doc.objects.length ? doc.objects.map(label).join(', ') : 'none';
  const surfaces = doc.surfaces.map((s) => ({ name: s.name, aspect: s.screen ? ('frame' as const) : r3(engine.surfaceVisual(s.id)?.aspect ?? 1) }));
  const objects = doc.objects.map((o) => {
    const size = o.units ? engine.objects.get(o.id)?.fileSize : null;
    return {
      name: o.name,
      file: o.source.kind === 'sample' ? `sample ${o.source.id}` : o.source.kind === 'group' ? 'group (no file)' : o.source.name,
      parent: doc.objects.find((p) => p.id === o.parent)?.name ?? null,
      ...(o.units ? { units: o.units } : {}),
      ...(o.units && size ? { size_mm: size.map((v) => Number((v * UNIT_MM[o.units!]).toPrecision(3))) as [number, number, number] } : {}),
    };
  });
  const soundtrack = doc.audio ? { name: doc.audio.name, duration: doc.audio.duration, offset: doc.audio.offset } : null;
  return { name: modelName, meshes, surfaces, objects, ...(doc.scene.unitMm && doc.objects.some((o) => o.units) ? { scene_unit_mm: doc.scene.unitMm } : {}), clips: engine.clipNames, assets, soundtrack };
}

/** Resolves { mesh, facing, tolerance } to triangles of the loaded model. */
export function targetResolver(engine: Engine): ApplyContext {
  const names = meshNames(engine);
  return {
    fileRadius: (id) => engine.objects.get(id)?.model ? engine.objects.get(id)!.fileRadius : null,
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
    resolveFileMaterial(name: string, object?: string): MaterialPart[] | string {
      const want = name.trim().toLowerCase();
      const obj = object?.trim().toLowerCase();
      const out: MaterialPart[] = [];
      engine.meshes.forEach((m, i) => {
        const ref = engine.meshRefs[i];
        if (obj && engine.objectName(ref.object).toLowerCase() !== obj) return;
        if (fileMaterialNames(m).some((n) => n.trim().toLowerCase() === want)) out.push({ object: ref.object, meshKey: ref.meshKey });
      });
      if (out.length) return out;
      const all = [...new Set(engine.meshes.flatMap(fileMaterialNames))];
      return `no part uses a file material named "${name}". File materials: ${all.slice(0, 30).join(', ') || 'none'}${all.length > 30 ? '…' : ''}`;
    },
    resolveTarget(target: Exclude<SetupTarget, 'existing' | 'screen' | 'state'>): SurfacePart[] | string {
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
      const finish = (triangles: number[]): SurfacePart[] | string => {
        if (!target.uncovered) return [{ object: ref.object, meshKey, triangles }];
        const open = atRest(engine, () => uncoveredTriangles(engine, mesh, triangles));
        if (!open.length) return `every face of "${names[index]}"${target.facing ? ` pointing ${typeof target.facing === 'string' ? target.facing : JSON.stringify(target.facing)}` : ''} lies under another part (big faces); use "uv": { "fit": "visible" } instead.`;
        return [{ object: ref.object, meshKey, triangles: open }];
      };
      if (!target.facing) {
        const g = mesh.geometry as THREE.BufferGeometry;
        const tris = (g.getIndex()?.count ?? g.getAttribute('position').count) / 3;
        return finish(Array.from({ length: tris }, (_, i) => i));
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
      return finish(triangles);
    },
    visibleWindow(parts, uv) {
      return atRest(engine, () => visibleWindow(engine, parts, uv));
    },
  };
}

/** The canvas region of these faces that no other part covers, edges snapped to the canvas. */
function visibleWindow(engine: Engine, parts: SurfacePart[], uv: UVSettings): [number, number, number, number] | string {
  const partMeshes: THREE.Mesh[] = [];
  const local = parts.flatMap((p) => {
    const m = engine.meshOf(p);
    if (!m) return [];
    partMeshes.push(m);
    return [{ meshKey: partMeshes.length - 1, triangles: p.triangles }];
  });
  if (!local.length) return 'the Surface has no faces.';
  const { parts: geoms } = buildSurfaceGeometry(local, partMeshes, engine.pivot, { ...uv, window: undefined }, 1);
  const temps = geoms.map((g) => {
    const m = new THREE.Mesh(g.geometry);
    partMeshes[g.meshKey].add(m);
    return m;
  });
  try {
    const cover = canvasCoverage(engine, temps, new Set(partMeshes), 1500);
    if (!cover.samples) return 'the Surface has no faces on its canvas.';
    if (cover.covered / cover.samples < 0.02) return 'no other part lies on it, so the canvas already fits.';
    const v = cover.visible;
    if (!v) return 'other parts cover all of it.';
    const lo = (x: number) => (x < 3 ? 0 : Math.round(x * 10) / 10);
    const hi = (x: number) => (x > 97 ? 100 : Math.round(x * 10) / 10);
    const w: [number, number, number, number] = [lo(v.x0), lo(v.y0), hi(v.x1), hi(v.y1)];
    if (w[0] === 0 && w[1] === 0 && w[2] === 100 && w[3] === 100) return 'the covered part is inside the canvas, not along an edge, so no crop helps; keep content clear of it (see inspect).';
    return w;
  } finally {
    for (const m of temps) {
      m.parent?.remove(m);
      m.geometry.dispose();
    }
  }
}

/** The triangles of a mesh that no other part lies on top of anywhere. */
function uncoveredTriangles(engine: Engine, mesh: THREE.Mesh, triangles: number[]): number[] {
  mesh.updateWorldMatrix(true, false);
  const g = mesh.geometry as THREE.BufferGeometry;
  const pos = g.getAttribute('position');
  const nrm = g.getAttribute('normal');
  const index = g.getIndex();
  const vi = (k: number) => (index ? index.getX(k) : k);
  const m = mesh.matrixWorld;
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(m);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), sn = new THREE.Vector3(), p = new THREE.Vector3();
  const test = new CoverTest(engine, new Set([mesh]));
  try {
    return triangles.filter((t) => {
      const [ia, ib, ic] = [vi(t * 3), vi(t * 3 + 1), vi(t * 3 + 2)];
      a.fromBufferAttribute(pos, ia).applyMatrix4(m);
      b.fromBufferAttribute(pos, ib).applyMatrix4(m);
      c.fromBufferAttribute(pos, ic).applyMatrix4(m);
      n.subVectors(b, a).cross(sn.subVectors(c, a));
      if (n.lengthSq() === 0) return false;
      n.normalize();
      if (nrm && sn.fromBufferAttribute(nrm, ia).applyMatrix3(normalMatrix).dot(n) < 0) n.negate();
      // Points every ~0.02 units over the face: partly covered faces go too.
      const L = Math.min(16, Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / 0.02)));
      return !lattice(L).some(([wb, wc]) => test.covered(p.set(0, 0, 0).addScaledVector(a, 1 - wb - wc).addScaledVector(b, wb).addScaledVector(c, wc), n));
    });
  } finally {
    test.done();
  }
}
