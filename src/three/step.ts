import * as THREE from 'three';
import occtWasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';
import type { StepMessage, StepRequest } from './step.worker';
import { loadProgress } from './loadProgress';

const onStepProgress = (text: string) => loadProgress.report(text);

let worker: Worker | null = null;
let nextId = 1;


/** STEP import through occt-import-js (OpenCascade compiled to WASM) in a Web Worker. */
export async function loadStep(data: ArrayBuffer): Promise<THREE.Object3D> {
  worker ??= new Worker(new URL('./step.worker.ts', import.meta.url), { type: 'module' });
  const w = worker;
  const id = nextId++;
  const started = performance.now();
  const meshes = await new Promise<Extract<StepMessage, { type: 'done' }>['meshes']>((resolve, reject) => {
    let ticker: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      clearInterval(ticker);
      w.removeEventListener('message', onMessage);
      w.removeEventListener('error', onError);
    };
    const onMessage = (e: MessageEvent<StepMessage>) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === 'progress') {
        clearInterval(ticker);
        if (m.stage === 'download') onStepProgress(`Downloading the CAD engine… ${Math.round((m.fraction ?? 0) * 100)}%`);
        else if (m.stage === 'build') onStepProgress('Building meshes…');
        else {
          // OpenCascade reports no progress while it tessellates; show the elapsed time instead.
          const t0 = performance.now();
          const show = () => onStepProgress(`Converting CAD geometry… ${Math.round((performance.now() - t0) / 1000)} s`);
          show();
          ticker = setInterval(show, 1000);
        }
      } else if (m.type === 'done') {
        stop();
        resolve(m.meshes);
      } else {
        stop();
        reject(new Error(m.message));
      }
    };
    const onError = (e: ErrorEvent) => {
      stop();
      worker = null;
      w.terminate();
      reject(new Error(e.message || 'STEP import failed'));
    };
    w.addEventListener('message', onMessage);
    w.addEventListener('error', onError);
    // The engine is resolved relative to this page so it works under any base path.
    const msg: StepRequest = { id, data, wasmUrl: new URL(occtWasmUrl, location.href).href };
    w.postMessage(msg, [data]);
  });
  const group = new THREE.Group();
  group.name = 'STEP';
  for (const m of meshes) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
    if (m.normal) g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
    else g.computeVertexNormals();
    g.setIndex(new THREE.BufferAttribute(m.index, 1));
    const color = m.color ? new THREE.Color(m.color[0], m.color[1], m.color[2]) : new THREE.Color('#c8ccd2');
    const mesh = new THREE.Mesh(g, new THREE.MeshPhysicalMaterial({ color, roughness: 0.45, metalness: 0.05 }));
    mesh.name = m.name;
    group.add(mesh);
  }
  if (import.meta.env.DEV) console.info(`STEP import: ${meshes.length} parts in ${Math.round(performance.now() - started)} ms`);
  return group;
}
