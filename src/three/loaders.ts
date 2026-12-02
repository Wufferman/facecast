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

/** Sets the renderer used to pick a GPU texture format for KTX2 textures. */
let ktx2Renderer: THREE.WebGLRenderer | null = null;
let decoderBase: string | null = null;
/** Overrides where Draco/Basis decoders are fetched from (the web component serves them next to its script). */
export function setDecoderBase(url: string) {
  decoderBase = url.endsWith('/') ? url : `${url}/`;
}
export function setLoaderRenderer(r: THREE.WebGLRenderer) {
  ktx2Renderer = r;
}

/**
 * glTF loader with the three common compression extensions:
 * KHR_draco_mesh_compression, EXT_meshopt_compression and KHR_texture_basisu (KTX2).
 * Decoders are served from /decoders and only fetched when a file needs them.
 */
async function gltfLoader() {
  const [{ GLTFLoader }, { DRACOLoader }, { KTX2Loader }, { MeshoptDecoder }] = await Promise.all([
    import('three/examples/jsm/loaders/GLTFLoader.js'),
    import('three/examples/jsm/loaders/DRACOLoader.js'),
    import('three/examples/jsm/loaders/KTX2Loader.js'),
    import('three/examples/jsm/libs/meshopt_decoder.module.js'),
  ]);
  const base = decoderBase ?? `${import.meta.env.BASE_URL}decoders/`;
  const loader = new GLTFLoader();
  loader.setDRACOLoader(new DRACOLoader().setDecoderPath(`${base}draco/`));
  const ktx2 = new KTX2Loader().setTranscoderPath(`${base}basis/`);
  if (ktx2Renderer) ktx2.detectSupport(ktx2Renderer);
  loader.setKTX2Loader(ktx2);
  loader.setMeshoptDecoder(MeshoptDecoder);
  return loader;
}

export async function loadModel(data: ArrayBuffer, format: ModelFormat): Promise<LoadedModel> {
  switch (format) {
    case 'glb':
    case 'gltf': {
      const loader = await gltfLoader();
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
