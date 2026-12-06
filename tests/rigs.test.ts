import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { fillRig, rigAt, rigAnimated, stretchCoord } from '../src/core/rigs';
import { RigDriver, restBounds, type RigHost } from '../src/three/rigDriver';
import { originalFace, splitAtPlanes } from '../src/three/splitZone';
import { applySetup, compactSetup, docToSetup, type ApplyContext, type Setup } from '../src/core/setup';
import { mergeNamed, preparePatch } from '../src/core/setupMerge';
import { emptyDoc, migrateDoc } from '../src/core/docDefaults';
import type { Doc, Rig } from '../src/types';

describe('rig evaluation', () => {
  it('stretches a zone and shifts what lies beyond, from the anchored end', () => {
    // Zone 1..3 doubled.
    expect(stretchCoord(0, 1, 3, 2, 'start')).toBe(0);
    expect(stretchCoord(2, 1, 3, 2, 'start')).toBe(3);
    expect(stretchCoord(4, 1, 3, 2, 'start')).toBe(6);
    expect(stretchCoord(4, 1, 3, 2, 'end')).toBe(4);
    expect(stretchCoord(0, 1, 3, 2, 'end')).toBe(-2);
    expect(stretchCoord(2, 1, 3, 2, 'center')).toBe(2);
    expect(stretchCoord(4, 1, 3, 2, 'center')).toBe(5);
    expect(stretchCoord(0, 1, 3, 2, 'center')).toBe(-1);
  });

  it('adds looping motions to keyframes', () => {
    const r = fillRig({ axis: 'y', motion: [{ type: 'breathe', amount: 0.5, speed: 1, delay: 0 }, { type: 'float', amount: 0.1, speed: 1, delay: 1 }], tracks: { rx: [{ id: 'a', t: 0, v: 0, ease: 'linear' }, { id: 'b', t: 2, v: 90, ease: 'linear' }] } });
    expect(rigAnimated(r)).toBe(true);
    expect(rigAnimated(fillRig({}))).toBe(false);
    const p0 = rigAt(r, 0);
    expect(p0.stretch).toBe(1);
    const half = rigAt(r, 0.5);
    expect(half.stretch).toBeCloseTo(1.5);
    expect(half.offset[1]).toBe(0); // float not started yet
    expect(half.rotation[0]).toBeCloseTo(22.5);
    expect(rigAt(r, 1.25).offset[1]).toBeCloseTo(0.1);
  });

  it('fills defaults and keeps zones ordered', () => {
    const r = fillRig({ zone: [3, 1], stretch: -4, motion: [{ type: 'nope' } as never] });
    expect(r.zone).toEqual([1, 3]);
    expect(r.stretch).toBe(0.01);
    expect(r.motion[0].type).toBe('float');
    expect(migrateDoc({}).rigs).toEqual([]);
  });
});

/** root (object space) → group (scaled, turned) → meshes */
function scene() {
  const root = new THREE.Group();
  const group = new THREE.Group();
  group.scale.setScalar(2);
  group.rotation.z = Math.PI / 2; // local x → object y
  root.add(group);
  // A bellows from x = 0..1 (object y 0..2) and an end plate beyond it.
  const bellows = new THREE.Mesh(new THREE.BoxGeometry(1, 0.5, 0.5).translate(0.5, 0, 0));
  const plate = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1, 1).translate(1.05, 0, 0));
  group.add(bellows, plate);
  for (const o of [group, bellows, plate]) {
    o.updateMatrix();
    o.matrixAutoUpdate = false;
  }
  return { root, group, bellows, plate };
}

const host = (s: ReturnType<typeof scene>, move: THREE.Mesh[] = []): RigHost => ({
  meshesOf: () => move,
  objectMeshes: () => [s.bellows, s.plate],
  rootOf: () => s.root,
});

const worldY = (m: THREE.Mesh, root: THREE.Object3D) => {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(m, true);
  return [box.min.y, box.max.y].map((v) => Math.round(v * 1000) / 1000 + 0);
};

describe('rig driver', () => {
  it('stretches the section through any transform, shifts what is beyond, and goes back to rest', () => {
    const s = scene();
    const plateGeometry = s.plate.geometry;
    const rig = fillRig({ id: 'r', kind: 'stretch', axis: 'y', zone: [0, 2], stretch: 1.5, anchor: 'start' });
    const d = new RigDriver();
    d.sync([rig], 1, host(s));
    d.apply(0);
    expect(worldY(s.bellows, s.root)).toEqual([0, 3]);
    // The plate moved rigidly: same geometry, a shifted matrix.
    expect(s.plate.geometry).toBe(plateGeometry);
    expect(worldY(s.plate, s.root)).toEqual([3, 3.2]);
    // At rest (to build overlays from), then posed again.
    d.toRest();
    expect(worldY(s.bellows, s.root)).toEqual([0, 2]);
    expect(worldY(s.plate, s.root)).toEqual([2, 2.2]);
    d.reapply();
    expect(worldY(s.plate, s.root)).toEqual([3, 3.2]);
    // Rest bounds don't see the pose.
    expect(restBounds(s.bellows, s.root).max.y).toBeCloseTo(2);
    // Removing the rig gives the meshes back as they were.
    d.sync([], 2, host(s));
    expect(worldY(s.bellows, s.root)).toEqual([0, 2]);
    expect(worldY(s.plate, s.root)).toEqual([2, 2.2]);
  });

  it('turns normals of slanted faces the way the stretch tilts them', () => {
    const root = new THREE.Group();
    // One triangle slanted 45° between y and z.
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 1], 3));
    g.computeVertexNormals();
    const mesh = new THREE.Mesh(g);
    root.add(mesh);
    const d = new RigDriver();
    d.sync([fillRig({ id: 'r', kind: 'stretch', axis: 'y', zone: [-1, 2], stretch: 2 })], 1, { meshesOf: () => [], objectMeshes: () => [mesh], rootOf: () => root });
    d.apply(0);
    const p = mesh.geometry.getAttribute('position');
    const n = new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('normal'), 0);
    // Stretched along y: the face is steeper, its normal leans towards z.
    const a = new THREE.Vector3().fromBufferAttribute(p, 0), b = new THREE.Vector3().fromBufferAttribute(p, 1), c = new THREE.Vector3().fromBufferAttribute(p, 2);
    const geometric = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
    expect(n.distanceTo(geometric)).toBeLessThan(1e-5);
    // The file's geometry is untouched (it may be shared).
    expect(g.getAttribute('position').getY(2)).toBe(1);
  });

  it('moves parts around their pivot and composes with presses on the mesh', () => {
    const s = scene();
    const lid = new THREE.Mesh(new THREE.BoxGeometry(1, 0.1, 1).translate(0.5, 0, 0));
    s.root.add(lid);
    const rig: Rig = fillRig({ id: 'lid', kind: 'move', axis: 'z', pivot: [0, 0, 0], rotation: [0, 0, 90] });
    const d = new RigDriver();
    d.sync([rig], 1, { meshesOf: () => [lid], objectMeshes: () => [], rootOf: () => s.root, basePosition: (m) => (m === lid ? new THREE.Vector3(0, 0, 0) : undefined) });
    d.apply(0);
    s.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(lid, true);
    expect(box.max.y).toBeCloseTo(1);
    expect(box.max.x).toBeCloseTo(0.05);
    // A press moves the mesh's position: the rig keeps it.
    lid.position.y = -0.1;
    d.apply(0);
    s.root.updateMatrixWorld(true);
    expect(new THREE.Box3().setFromObject(lid, true).max.y).toBeCloseTo(0.9);
  });
});

const MESHES = ['Body', 'Bellows', 'Lid'];
const ctx: ApplyContext = {
  resolveTarget: (t) => {
    const i = MESHES.indexOf(t.mesh);
    return i < 0 ? `there is no mesh named "${t.mesh}"` : [{ meshKey: i, triangles: t.facing ? [0] : [0, 1] }];
  },
  measure: (parts) => (parts.some((p) => p.meshKey === 1) ? { min: [-0.2, 0.3, -0.2], max: [0.2, 0.9, 0.2] } : { min: [-1, 1, -1], max: [1, 1.2, 0] }),
};

function doc(): Doc {
  const d = emptyDoc();
  d.objects = migrateDoc({ model: { kind: 'sample', id: 'handheld' } }).objects;
  return d;
}
const withRigs = (d: Doc, rigs: unknown): Setup => ({ ...docToSetup(d), rigs: rigs as Setup['rigs'] });

describe('cutting triangles at the zone ends', () => {
  /** A slanted face (z = y / 2) of two big triangles across y = -1..1, with a UV. */
  const slanted = () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, -0.5, 1, -1, -0.5, 1, 1, 0.5, -1, 1, 0.5], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.computeVertexNormals();
    return g;
  };

  it('cuts every triangle that spans a zone end, keeping the file triangle numbers', () => {
    const g = slanted();
    const cut = splitAtPlanes(g, [0, 1, 0, 0], -0.2, 0.2)!;
    const out = cut.geometry;
    const pos = out.getAttribute('position');
    const idx = out.getIndex()!;
    const tris = idx.count / 3;
    expect(tris).toBeGreaterThan(2);
    expect(cut.faceOrigin).toHaveLength(tris);
    for (let t = 0; t < tris; t++) {
      // All three corners in one band: below, inside or above the zone.
      const ys = [0, 1, 2].map((i) => pos.getY(idx.getX(t * 3 + i)));
      const lo = Math.min(...ys), hi = Math.max(...ys);
      expect(hi <= -0.2 + 1e-6 || (lo >= -0.2 - 1e-6 && hi <= 0.2 + 1e-6) || lo >= 0.2 - 1e-6).toBe(true);
      expect([0, 1]).toContain(cut.faceOrigin[t]);
    }
    // New vertices lie on the face, with their UVs interpolated.
    const uv = out.getAttribute('uv');
    for (let i = 4; i < pos.count; i++) {
      expect(pos.getZ(i)).toBeCloseTo(pos.getY(i) / 2);
      expect(uv.getY(i)).toBeCloseTo((pos.getY(i) + 1) / 2);
    }
    // Hits on an appended piece name the file's triangle.
    const mesh = new THREE.Mesh(out);
    expect(originalFace(mesh, 0)).toBe(0);
    expect(originalFace(mesh, tris - 1)).toBe(cut.faceOrigin[tris - 1]);
    expect(splitAtPlanes(g, [0, 1, 0, 0], 2, 3)).toBeNull();
  });

  it('a stretched slanted face stays one flat face, and the file geometry comes back at rest', () => {
    const root = new THREE.Group();
    const g = slanted();
    const mesh = new THREE.Mesh(g);
    root.add(mesh);
    const d = new RigDriver();
    d.sync([fillRig({ id: 'r', kind: 'stretch', axis: 'y', zone: [-0.2, 0.2], stretch: 3, anchor: 'center' })], 1, { meshesOf: () => [], objectMeshes: () => [mesh], rootOf: () => root });
    d.apply(0);
    expect(mesh.geometry).not.toBe(g);
    const pos = mesh.geometry.getAttribute('position');
    // z is untouched (the stretch only moves along y), y is mapped piecewise: the zone 0.4 → 1.2 long.
    let maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) maxY = Math.max(maxY, pos.getY(i));
    expect(maxY).toBeCloseTo(1.4);
    d.toRest();
    expect(mesh.geometry).toBe(g);
    d.reapply();
    expect(mesh.geometry).not.toBe(g);
  });
});

describe('rigs in the setup format', () => {
  it('measures zones, axes and pivots from the parts', () => {
    const r = applySetup(
      doc(),
      withRigs(doc(), [
        { name: 'Bellows', kind: 'stretch', parts: ['Bellows'], motion: [{ type: 'breathe' }] },
        { name: 'Lid', parts: ['Lid'], axis: 'x', pivot: 'end', keyframes: { rx: [{ t: 0, v: 0 }, { t: 1, v: -100 }] } },
      ]),
      ctx,
    );
    expect(r.errors).toEqual([]);
    const [b, l] = r.doc.rigs!;
    expect(b.axis).toBe('y');
    expect(b.zone).toEqual([0.3, 0.9]);
    expect(b.motion[0]).toEqual({ type: 'breathe', amount: 0.3, speed: 0.5, delay: 0 });
    expect(l.pivot).toEqual([1, 1.1, -0.5]);
    expect(l.tracks.rx).toHaveLength(2);
  });

  it('round-trips compactly without changes', () => {
    const first = applySetup(doc(), withRigs(doc(), [{ name: 'Bellows', kind: 'stretch', parts: ['Bellows'], motion: [{ type: 'breathe', amount: 0.4 }] }]), ctx).doc;
    const compact = compactSetup(docToSetup(first));
    expect(compact.rigs![0]).toEqual({ name: 'Bellows', kind: 'stretch', axis: 'y', zone: [0.3, 0.9], motion: [{ type: 'breathe', amount: 0.4, speed: 0.5, delay: 0 }] });
    const again = applySetup(first, compact, ctx);
    expect(again.doc.rigs).toEqual(first.rigs);
    expect(again.summary).toEqual(['No visible changes.']);
  });

  it('new parts in a patch re-measure the zone; misspelt names and motions are explained', () => {
    const first = applySetup(doc(), withRigs(doc(), [{ name: 'S', kind: 'stretch', parts: ['Bellows'] }]), ctx).doc;
    const full = docToSetup(first) as unknown as Record<string, unknown>;
    const r = applySetup(first, mergeNamed(full, { rigs: { S: { parts: ['Body'] } } }) as unknown as Setup, ctx);
    expect(r.doc.rigs![0].zone).toEqual([1, 1.2]);
    const bad = preparePatch(compactSetup(docToSetup(first)) as unknown as Record<string, unknown>, { rigs: { s2: { stretch: 2 } } });
    expect(bad.errors[0]).toContain('No rig named "s2"');
    const m = applySetup(first, mergeNamed(full, { rigs: { S: { motion: [{ type: 'breath' }] } } }) as unknown as Setup, ctx);
    expect(m.warnings.join(' ')).toContain('did you mean "breathe"');
  });

  it('needs parts for a new rig', () => {
    const r = applySetup(doc(), withRigs(doc(), [{ name: 'X', kind: 'move' }]), ctx);
    expect(r.errors[0]).toContain('needs "parts"');
  });
});
