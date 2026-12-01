import * as THREE from 'three';
import occtWasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';

interface OcctMesh {
  name?: string;
  color?: [number, number, number];
  attributes: { position: { array: number[] }; normal?: { array: number[] } };
  index: { array: number[] };
}

interface OcctResult {
  success: boolean;
  meshes: OcctMesh[];
}

type OcctModule = { ReadStepFile(content: Uint8Array, params: unknown): OcctResult };
let occtPromise: Promise<OcctModule> | null = null;

/** STEP import through occt-import-js (OpenCascade compiled to WASM), loaded on demand. */
export async function loadStep(data: ArrayBuffer): Promise<THREE.Object3D> {
  if (!occtPromise) {
    occtPromise = import('occt-import-js').then((m) => {
      const init = (m as unknown as { default: (opts: unknown) => Promise<OcctModule> }).default;
      return init({ locateFile: () => occtWasmUrl });
    });
  }
  const occt = await occtPromise;
  const result = occt.ReadStepFile(new Uint8Array(data), { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 });
  if (!result.success) throw new Error('Could not read STEP file');
  const group = new THREE.Group();
  group.name = 'STEP';
  for (const m of result.meshes) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
    if (m.attributes.normal) g.setAttribute('normal', new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
    else g.computeVertexNormals();
    g.setIndex(m.index.array);
    const color = m.color ? new THREE.Color(m.color[0], m.color[1], m.color[2]) : new THREE.Color('#c8ccd2');
    const mesh = new THREE.Mesh(g, new THREE.MeshPhysicalMaterial({ color, roughness: 0.45, metalness: 0.05 }));
    mesh.name = m.name || 'Part';
    group.add(mesh);
  }
  return group;
}
