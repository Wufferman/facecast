import type * as THREE from 'three';

/** Meshes in depth-first traversal order; the index is the stable meshKey. */
export function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !m.userData.facecastOverlay && m.geometry?.getAttribute('position')) out.push(m);
  });
  return out;
}
