import * as THREE from 'three';
import type { SurfacePart, UVSettings } from '../types';
import { projectUV } from '../core/uv';

export interface PartGeometry {
  meshKey: number;
  geometry: THREE.BufferGeometry;
}

/** World-space size of the offset that lifts overlays off the original surface. */
export function overlayOffset(modelRadius: number): number {
  return Math.max(1e-6, modelRadius * 2e-4);
}

function readTriangle(
  mesh: THREE.Mesh,
  tri: number,
  out: { p: THREE.Vector3[]; n: THREE.Vector3[] },
) {
  const g = mesh.geometry as THREE.BufferGeometry;
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const index = g.getIndex();
  for (let c = 0; c < 3; c++) {
    const vi = index ? index.getX(tri * 3 + c) : tri * 3 + c;
    out.p[c].fromBufferAttribute(pos, vi);
    if (nor) out.n[c].fromBufferAttribute(nor, vi);
  }
  if (!nor) {
    const fn = new THREE.Vector3().subVectors(out.p[1], out.p[0]).cross(new THREE.Vector3().subVectors(out.p[2], out.p[0])).normalize();
    for (let c = 0; c < 3; c++) out.n[c].copy(fn);
  }
}

/**
 * Builds overlay geometry for a Surface: one geometry per part, in the local
 * space of that part's mesh (so overlays are parented to the mesh and follow it).
 * UVs are projected in a shared space (the model root) so multi-mesh surfaces line up.
 */
export function buildSurfaceGeometry(
  parts: SurfacePart[],
  meshes: THREE.Mesh[],
  root: THREE.Object3D,
  uv: UVSettings,
  modelRadius: number,
): { parts: PartGeometry[]; aspect: number } {
  root.updateWorldMatrix(true, true);
  const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const valid = parts.filter((p) => meshes[p.meshKey] && p.triangles.length > 0);
  const total = valid.reduce((s, p) => s + p.triangles.length, 0);
  const shared = new Float32Array(total * 9);
  const tmp = { p: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], n: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] };
  const local: { positions: Float32Array; normals: Float32Array }[] = [];
  const worldOffset = overlayOffset(modelRadius);
  const scaleV = new THREE.Vector3();
  let o = 0;
  for (const part of valid) {
    const mesh = meshes[part.meshKey];
    mesh.updateWorldMatrix(true, false);
    const toShared = new THREE.Matrix4().multiplyMatrices(rootInv, mesh.matrixWorld);
    mesh.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), scaleV);
    const localOffset = worldOffset / Math.max(1e-9, Math.max(Math.abs(scaleV.x), Math.abs(scaleV.y), Math.abs(scaleV.z)));
    const triCount = (mesh.geometry.getIndex()?.count ?? mesh.geometry.getAttribute('position').count) / 3;
    const positions = new Float32Array(part.triangles.length * 9);
    const normals = new Float32Array(part.triangles.length * 9);
    const v = new THREE.Vector3();
    part.triangles.forEach((tri, i) => {
      if (tri >= triCount) return;
      readTriangle(mesh, tri, tmp);
      for (let c = 0; c < 3; c++) {
        const p = tmp.p[c];
        const n = tmp.n[c].normalize();
        positions[i * 9 + c * 3] = p.x + n.x * localOffset;
        positions[i * 9 + c * 3 + 1] = p.y + n.y * localOffset;
        positions[i * 9 + c * 3 + 2] = p.z + n.z * localOffset;
        normals[i * 9 + c * 3] = n.x;
        normals[i * 9 + c * 3 + 1] = n.y;
        normals[i * 9 + c * 3 + 2] = n.z;
        v.copy(p).applyMatrix4(toShared);
        shared[o++] = v.x;
        shared[o++] = v.y;
        shared[o++] = v.z;
      }
    });
    local.push({ positions, normals });
  }
  const { uvs, aspect } = projectUV(shared, uv);
  let uo = 0;
  const out: PartGeometry[] = valid.map((part, i) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(local[i].positions, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(local[i].normals, 3));
    const count = part.triangles.length * 6;
    g.setAttribute('uv', new THREE.BufferAttribute(uvs.slice(uo, uo + count), 2));
    uo += count;
    g.computeBoundingSphere();
    return { meshKey: part.meshKey, geometry: g };
  });
  return { parts: out, aspect };
}

/** Plain highlight geometry (no UVs) for the live selection. */
export function buildHighlightGeometry(mesh: THREE.Mesh, triangles: number[], modelRadius: number): THREE.BufferGeometry {
  const { parts } = buildSurfaceGeometry([{ meshKey: 0, triangles }], [mesh], mesh, { projection: 'box', rotation: 0, scale: 1, offset: [0, 0], flipU: false, flipV: false, axis: 'auto' }, modelRadius * 1.25);
  return parts[0]?.geometry ?? new THREE.BufferGeometry();
}
