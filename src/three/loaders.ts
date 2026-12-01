import * as THREE from 'three';
import type { ModelFormat } from '../types';

export interface LoadedModel {
  object: THREE.Object3D;
  clips: THREE.AnimationClip[];
}

export const MODEL_EXTENSIONS: Record<string, ModelFormat> = {
  glb: 'glb',
  gltf: 'gltf',
  obj: 'obj',
  stl: 'stl',
  step: 'step',
  stp: 'step',
};

export function formatFromName(name: string): ModelFormat | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return MODEL_EXTENSIONS[ext] ?? null;
}

const defaultMaterial = () => new THREE.MeshPhysicalMaterial({ color: '#c8ccd2', roughness: 0.45, metalness: 0.05 });

export async function loadModel(data: ArrayBuffer, format: ModelFormat): Promise<LoadedModel> {
  switch (format) {
    case 'glb':
    case 'gltf': {
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const loader = new GLTFLoader();
      const gltf = await loader.parseAsync(format === 'glb' ? data : new TextDecoder().decode(data), '');
      return { object: gltf.scene, clips: gltf.animations ?? [] };
    }
    case 'obj': {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
      const obj = new OBJLoader().parse(new TextDecoder().decode(data));
      obj.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          if (!m.geometry.getAttribute('normal')) m.geometry.computeVertexNormals();
          m.material = defaultMaterial();
        }
      });
      return { object: obj, clips: [] };
    }
    case 'stl': {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
      const geo = new STLLoader().parse(data);
      if (!geo.getAttribute('normal')) geo.computeVertexNormals();
      const hasColors = !!geo.getAttribute('color');
      const mat = defaultMaterial();
      if (hasColors) mat.vertexColors = true;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'STL';
      const group = new THREE.Group();
      group.add(mesh);
      return { object: group, clips: [] };
    }
    case 'step': {
      const { loadStep } = await import('./step');
      return { object: await loadStep(data), clips: [] };
    }
  }
}

/** Meshes in depth-first traversal order; the index is the stable meshKey. */
export function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && !m.userData.facecastOverlay && m.geometry?.getAttribute('position')) out.push(m);
  });
  return out;
}
