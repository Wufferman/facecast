/// <reference lib="webworker" />
/**
 * STEP → triangles with occt-import-js (OpenCascade as WASM), off the main thread so a
 * large CAD file doesn't freeze the editor. The engine (≈7.6 MB WASM) is downloaded once
 * with progress and kept for later imports.
 */
import occtImport from 'occt-import-js';

interface OcctMesh {
  name?: string;
  color?: [number, number, number];
  attributes: { position: { array: number[] }; normal?: { array: number[] } };
  index: { array: number[] };
}
type OcctModule = { ReadStepFile(content: Uint8Array, params: unknown): { success: boolean; meshes: OcctMesh[] } };

export type StepRequest = { id: number; data: ArrayBuffer; wasmUrl: string };
export type StepMeshOut = { name: string; color: [number, number, number] | null; position: Float32Array; normal: Float32Array | null; index: Uint32Array };
export type StepMessage =
  | { id: number; type: 'progress'; stage: 'download' | 'convert' | 'build'; fraction?: number }
  | { id: number; type: 'done'; meshes: StepMeshOut[] }
  | { id: number; type: 'error'; message: string };

let occt: Promise<OcctModule> | null = null;
const post = (m: StepMessage, transfer: Transferable[] = []) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m, transfer);

async function download(url: string, id: number): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Could not download the STEP engine (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (total) post({ id, type: 'progress', stage: 'download', fraction: got / total });
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out.buffer;
}

self.onmessage = async (e: MessageEvent<StepRequest>) => {
  const { id, data, wasmUrl } = e.data;
  try {
    if (!occt) {
      const init = occtImport as unknown as (opts: unknown) => Promise<OcctModule>;
      occt = download(wasmUrl, id).then((wasmBinary) => init({ wasmBinary }));
      occt.catch(() => (occt = null));
    }
    const lib = await occt;
    post({ id, type: 'progress', stage: 'convert' });
    const result = lib.ReadStepFile(new Uint8Array(data), { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.5 });
    if (!result.success) throw new Error('Could not read STEP file');
    post({ id, type: 'progress', stage: 'build' });
    const meshes: StepMeshOut[] = result.meshes.map((m) => ({
      name: m.name || 'Part',
      color: m.color ?? null,
      position: new Float32Array(m.attributes.position.array),
      normal: m.attributes.normal ? new Float32Array(m.attributes.normal.array) : null,
      index: new Uint32Array(m.index.array),
    }));
    const transfer = meshes.flatMap((m) => [m.position.buffer, m.index.buffer, ...(m.normal ? [m.normal.buffer] : [])]);
    post({ id, type: 'done', meshes }, transfer);
  } catch (err) {
    post({ id, type: 'error', message: (err as Error).message || String(err) });
  }
};
